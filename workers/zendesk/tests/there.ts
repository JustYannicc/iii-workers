// What Zendesk has, in the shapes its reference documents, with made-up ids: the records an
// approved call names, read before anything changes.
import type { Sent } from "connect/testing";

import type { Has } from "./gate.ts";
import { ok, rawTicket } from "./harness.ts";

export const SIDE = "8566255a-ece5-11e8-857d-493066fa7b17";

/** What the records are called: one thing of them may be otherwise. */
export interface World {
  readonly address: string;
  readonly name: string;
  readonly subject: string;
}
const USUAL: World = {
  address: "ada@example.com",
  name: "Support",
  subject: "Printer jam",
};

const people = (sent: Sent, address: string) =>
  ok({
    users: (sent.query?.ids ?? "").split(",").map((id) => ({
      email: id === "901" ? address : `agent${id}@example.com`,
      id: Number(id),
      name: "Someone",
    })),
  });

/** A comment as Zendesk lists it, with its files. */
export const comment = (
  id: number,
  isPublic: boolean,
  attachments: readonly {
    readonly file_name: string | null;
    readonly id: number;
  }[]
) => ({
  attachments,
  author_id: 905,
  body: "See the file",
  created_at: "2026-12-01T09:00:00Z",
  id,
  public: isPublic,
});

/** Who may use a view or a macro, as Zendesk writes it: here one group. */
export const RESTRICTION = { id: 360, ids: [360], type: "Group" };

const routes = ({ address, name, subject }: World) => {
  const suspended = { author: { email: address }, id: 5, subject };
  const answers = {
    "/api/v2/api_tokens.json": () =>
      ok({
        api_tokens: [
          {
            active: true,
            assigned_user_id: 42,
            created_at: "2026-01-01",
            description: name,
            id: 4,
            last_used: "2026-12-20T07:08:09Z",
            user_email: address,
            user_id: 901,
            user_name: "Someone",
          },
        ],
      }),
    "/api/v2/deleted_tickets": () =>
      ok({ deleted_tickets: [{ id: 7, subject }] }),
    "/api/v2/groups/360": () => ok({ group: { id: 360, name } }),
    "/api/v2/groups/360.json": () => ok({ group: { id: 360, name } }),
    "/api/v2/macros/3": () =>
      ok({ macro: { id: 3, restriction: RESTRICTION, title: name } }),
    "/api/v2/macros/3.json": () =>
      ok({
        macro: {
          actions: [
            { field: "status", value: "solved" },
            { field: "current_tags", value: "thanked" },
            { field: "cc", value: "77" },
            { field: "comment_value_html", value: "<p>Thanks!</p>" },
            { field: "comment_mode_is_public", value: "true" },
          ],
          id: 3,
          title: name,
        },
      }),
    "/api/v2/macros/3/attachments.json": () =>
      ok({ macro_attachments: [{ filename: "manual.pdf", id: 100 }] }),
    "/api/v2/oauth/clients/9.json": () =>
      ok({
        client: {
          company: "Acme",
          id: 9,
          identifier: "agents",
          name,
          scope: "tickets:read",
          redirect_uri: ["https://old.example.com/back"],
          user_id: 901,
        },
      }),
    "/api/v2/oauth/tokens.json": () =>
      ok({
        tokens: [
          { client_id: 9, created_at: "2026-01-01", id: 12, user_id: 901 },
        ],
      }),
    "/api/v2/organizations/12": () =>
      ok({ organization: { id: 12, name, notes: "Old" } }),
    "/api/v2/suspended_tickets/5": () => ok({ suspended_ticket: suspended }),
    "/api/v2/ticket_fields/88.json": () =>
      ok({ ticket_field: { id: 88, title: name } }),
    // What a GET of the path a deletion goes to answers.
    "/api/v2/tickets/7": () => ok({ ticket: { id: 7, subject } }),
    "/api/v2/tickets/7.json": () =>
      ok({ ticket: rawTicket(7, "acme", { subject }) }),
    // https://developer.zendesk.com/api-reference/ticketing/business-rules/macros/
    "/api/v2/tickets/7/macros/3/apply.json": () =>
      ok({
        result: {
          comment: {
            body: "Thanks!",
            html_body: "<p>Thanks!</p>",
            public: true,
            uploads: ["macro-file"],
          },
          ticket: {
            ...rawTicket(7, "acme", { subject }),
            email_cc_ids: [77],
            status: "solved",
            tags: ["hardware", "thanked"],
          },
        },
      }),
    [`/api/v2/tickets/7/side_conversations/${SIDE}`]: () =>
      ok({ side_conversation: { id: SIDE, subject: name } }),
    // Somebody else's, with one person copied in and one agent following.
    "/api/v2/tickets/8.json": () =>
      ok({
        ticket: rawTicket(8, "acme", {
          email_cc_ids: [77],
          follower_ids: [42],
          requester_id: 905,
          subject: "Again",
        }),
      }),
    // Its files: one the customer sent, one on an internal note.
    "/api/v2/tickets/8/comments.json": () =>
      ok({
        comments: [
          comment(1, true, [{ file_name: "a.png", id: 31 }]),
          comment(2, false, [{ file_name: "a.pdf", id: 32 }]),
        ],
        meta: { has_more: false },
      }),
    "/api/v2/users/show_many.json": (sent: Sent) => people(sent, address),
    "/api/v2/views/50": () =>
      ok({ view: { id: 50, restriction: RESTRICTION, title: name } }),
  } satisfies Record<string, Has>;
  return new Map<string, Has>(Object.entries(answers));
};

/** Zendesk's answers to every read, with something of them otherwise. */
export const world = (otherwise: Partial<World> = {}): Has => {
  const at = routes({ ...USUAL, ...otherwise });
  return (sent) => at.get(sent.path)?.(sent) ?? ok({ error: "Not found" }, 404);
};
