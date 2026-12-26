// Every function that asks the person first, one row each: what the person reads, every request in
// order, and a change of each field it takes. asks.test.ts and fields.test.ts go through it.
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { toldOtherwise, unmarkedAddresses } from "person-approval/testing";

import * as contracts from "../src/contracts.ts";
import {
  allowed,
  denied,
  lineOf,
  linesOf,
  linesOfAny,
  unasked,
} from "./gate.ts";
import type { Describe, Has } from "./gate.ts";
import { ok, rawTicket } from "./harness.ts";
import { world } from "./there.ts";
import type { World } from "./there.ts";

type Ran = Awaited<ReturnType<typeof denied>>;
const asJson = Schema.decodeUnknownSync(Schema.Json);

export interface Change {
  /** Where what is said of a call is not what its function does with it. */
  readonly toldOtherwise: () => Promise<readonly string[]>;
  readonly id: string;
  readonly approved: () => Promise<Ran>;
  readonly denied: () => Promise<Ran>;
  readonly unasked: () => Promise<Ran>;
  /** The addresses its samples hold whose line does not say that a letter of them is another one. */
  readonly unmarked: () => Promise<readonly string[]>;
  /** Approved, while Zendesk has something else than the person read. */
  readonly elsewhere: readonly (() => Promise<Ran>)[];
  readonly expected: {
    /** What the change, or its first request when it takes several, sends. */
    readonly body: unknown;
    readonly line: string;
    readonly paths: readonly string[];
  };
  readonly line: () => Promise<string>;
  /** The line of the plain call, then of each sample; `text` in place of every free text. */
  readonly samples: (
    text?: string
  ) => Promise<readonly (readonly [sample: string, line: string])[]>;
  readonly sampled: readonly string[];
  /** The lines of other inputs than the plain call, made of it; one its contract refuses has none. */
  readonly linesWith: (
    others: (
      input: typeof Schema.Json.Type
    ) => readonly (typeof Schema.Json.Type)[]
  ) => Promise<readonly string[]>;
}

const ANSWER = ok({
  api_token: { active: false, description: "Support", id: 4 },
  client: { id: 9, identifier: "agents", name: "Support", redirect_uri: [] },
  ticket: rawTicket(7),
  upload: { attachment: { id: 77 }, token: "up1" },
});
/** The texts a line may cut. */
const FREE = ["body", "subject"];

/** Reads answered by what Zendesk has, and the change itself. */
const has =
  (there: Has): Has =>
  (sent) =>
    sent.method === "GET" ? there(sent) : ANSWER;

const change = <I extends object, O, E>(row: {
  readonly contract: FunctionSpec<I, O, E>;
  readonly describe: Describe<I>;
  readonly input: NoInfer<I>;
  readonly expected: Change["expected"];
  readonly otherwise?: readonly Partial<World>[];
  /** What has to have happened before it, such as the upload of a file it names. */
  readonly first?: () => Promise<Ran>;
  /** The call the samples change, where `input` gives too much to add to. */
  readonly plain?: NoInfer<I>;
  readonly fields: { readonly [K in keyof I]-?: readonly Partial<I>[] };
}): Change => {
  const { contract, describe, expected, input } = row;
  const start = row.plain ?? input;
  const samples = Object.values<readonly Partial<I>[]>(row.fields).flat();
  return {
    approved: async () => {
      await row.first?.();
      return await allowed(contract, input, has(world()));
    },
    denied: async () => await denied(contract, input, has(world())),
    elsewhere: (row.otherwise ?? []).map((one) => async () => {
      await row.first?.();
      return await allowed(contract, input, has(world(one)));
    }),
    expected,
    id: contract.id,
    toldOtherwise: async () =>
      await toldOtherwise({ calls: [input], contract, describe }),
    line: async () => await lineOf(describe, input),
    linesWith: async (others) =>
      await linesOfAny(describe, others(asJson(start))),
    sampled: Object.keys(row.fields),
    samples: async (text) => {
      const inputs = [{}, ...samples].map((sample) => {
        const call = { ...start, ...sample };
        const longer = FREE.filter((name) => Object.hasOwn(call, name));
        return text === undefined
          ? call
          : {
              ...call,
              ...Object.fromEntries(longer.map((name) => [name, text])),
            };
      });
      const lines = await linesOf(describe, inputs);
      return lines.map(
        (line, at) =>
          [
            at === 0 ? "the plain call" : JSON.stringify(samples[at - 1]),
            line,
          ] as const
      );
    },
    unasked: async () => await unasked(contract, input, has(world())),
    unmarked: async () =>
      await unmarkedAddresses({
        calls: [input, start, ...samples.map((one) => ({ ...start, ...one }))],
        contract,
        lineOf: async (call) => await lineOf(describe, call),
      }),
  };
};

const account = [{ account: "home" }];
const on = { requester_now: "ada@example.com", subject_now: "Printer jam" };
const ons = {
  cc_now: [{ cc_now: ["bo@example.com"] }],
  followers_now: [{ followers_now: ["bo@example.com"] }],
  incidents_now: [
    { incidents_now: 1, status: "solved" as const },
    { incidents_now: 14, status: "solved" as const },
  ],
  requester_now: [{ requester_now: "di@example.com" }],
  subject_now: [{ subject_now: "Else" }],
};
const status = [{ status: "open" as const }, { status: "hold" as const }];
const sets = {
  custom_fields: [
    { custom_fields: [{ id: 88, title: "Plan", value: "gold" }] },
    { custom_fields: [{ id: 88, title: "Plan", value: ["gold", "blue"] }] },
    { custom_fields: [{ id: 88, title: "Plan", value: null }] },
    { custom_fields: [{ id: 88, title: "Size", value: true }] },
    { custom_fields: [{ id: 89, title: "Size", value: 4 }] },
  ],
  group_id: [{ group_id: 360, group_name: "Support" }],
  group_name: [{ group_id: 360, group_name: "Sales" }],
  priority: [{ priority: "low" as const }],
  type: [{ type: "task" as const }],
};
const assignee = {
  assignee_email: [{ assignee_email: "cy@example.com", assignee_id: 42 }],
  assignee_id: [{ assignee_email: "agent42@example.com", assignee_id: 42 }],
};
const PEOPLE = (...ids: readonly number[]) =>
  `GET /api/v2/users/show_many.json?ids=${ids.join("%2C")}`;
const TICKET = ["GET /api/v2/tickets/7.json", PEOPLE(901)];
const TOKENS = "GET /api/v2/api_tokens.json?include_users=true";
const OTHER = [
  { subject: "Another jam" },
  { address: "grace@example.com" },
] as const;
const comment = {
  files: [{ id: 100, name: "manual.pdf" }],
  formatted: true,
  public: true,
  text: "<p>Thanks!</p>",
  uploads: ["macro-file"],
};

const file = {
  base64: "aGk=",
  content_type: "text/plain",
  file_name: "a.txt",
};
/** The file a reply names, uploaded by the worker as up1. */
const uploadFirst = async () =>
  await allowed(contracts.createUpload, file, has(world()));

export const changes: readonly Change[] = [
  change({
    contract: contracts.createTicket,
    describe: contracts.describeCreateTicket,
    expected: {
      body: {
        ticket: {
          assignee_id: 42,
          comment: { body: "It jams.", public: false },
          custom_fields: [{ id: 88, value: "gold" }],
          group_id: 360,
          requester: { email: "ada@example.com", name: "Ada" },
          subject: "Printer jam",
          tags: ["vip"],
        },
      },
      line: 'Open the Zendesk ticket "Printer jam" for "ada@example.com" ("Ada"), with the internal note "It jams."; assignee "agent42@example.com" (42), group "Support" (360), "Support" (88) "gold", tags "vip". Zendesk may mail them and its agents. As account "work"',
      paths: [
        PEOPLE(42),
        "GET /api/v2/groups/360.json",
        "GET /api/v2/ticket_fields/88.json",
        "POST /api/v2/tickets.json",
      ],
    },
    fields: {
      account,
      ...assignee,
      body: [{ body: "Else" }],
      ...sets,
      public: [{ public: false }],
      requester: [
        { requester: { email: "ada@example.com" } },
        { requester: { email: "ada@example.com", name: "Ada" } },
        { requester: { called: "ada@example.com", id: 901 } },
        { requester: { called: "di@example.com", id: 901 } },
      ],
      status,
      subject: [{ subject: "Else" }],
      tags: [{ tags: ["vip"] }],
    },
    input: {
      account: "work",
      assignee_email: "agent42@example.com",
      assignee_id: 42,
      body: "It jams.",
      custom_fields: [{ id: 88, title: "Support", value: "gold" }],
      group_id: 360,
      group_name: "Support",
      public: false,
      requester: { email: "ada@example.com", name: "Ada" },
      subject: "Printer jam",
      tags: ["vip"],
    },
    otherwise: [{ name: "Sales" }],
    plain: { body: "It jams.", subject: "Printer jam" },
  }),
  change({
    contract: contracts.updateTicket,
    describe: contracts.describeUpdateTicket,
    expected: {
      body: {
        ticket: {
          additional_tags: ["vip"],
          assignee_id: null,
          remove_tags: ["hardware"],
          safe_update: true,
          status: "pending",
          updated_stamp: "2026-12-02T10:00:00Z",
        },
      },
      line: 'Change the Zendesk ticket "Printer jam" (7) of "ada@example.com": status pending, assigned to nobody, add tags "vip", take off tags "hardware", if unchanged since "2026-12-02T10:00:00Z". They and agents may be mailed. As account "work"',
      paths: [...TICKET, "PUT /api/v2/tickets/7.json"],
    },
    fields: {
      account,
      add_tags: [{ add_tags: ["vip"] }],
      ...assignee,
      ...ons,
      ...sets,
      due_at: [{ due_at: "2026-12-31T10:00:00Z" }, { due_at: null }],
      id: [{ id: 55 }],
      remove_tags: [{ remove_tags: ["vip"] }],
      status: [{ status: "hold" }],
      subject: [{ subject: "Else" }],
      updated_at: [{ updated_at: "2026-12-02T10:00:00Z" }],
    },
    input: {
      account: "work",
      add_tags: ["vip"],
      assignee_id: null,
      id: 7,
      ...on,
      remove_tags: ["hardware"],
      status: "pending",
      updated_at: "2026-12-02T10:00:00Z",
    },
    otherwise: OTHER,
    plain: { id: 7, ...on, status: "open" },
  }),
  change({
    contract: contracts.createComment,
    first: uploadFirst,
    describe: contracts.describeCreateComment,
    expected: {
      body: {
        ticket: {
          comment: { body: "Fixed.", public: true, uploads: ["up1"] },
          safe_update: true,
          status: "solved",
          updated_stamp: "2026-12-02T10:00:00Z",
        },
      },
      line: 'Reply in PUBLIC on the Zendesk ticket "Printer jam" (7) of "ada@example.com": "Fixed.", files "a.txt" ("up1"), status solved. They are mailed. As account "work"',
      paths: [...TICKET, "PUT /api/v2/tickets/7.json"],
    },
    fields: {
      account,
      body: [{ body: "Else" }],
      ...ons,
      public: [{ public: false }],
      status,
      ticket_id: [{ ticket_id: 55 }],
      uploads: [
        { uploads: [{ file_name: "a.txt", upload: "up1" }] },
        { uploads: [{ file_name: "b.txt", upload: "up1" }] },
        { uploads: [{ file_name: "a.txt", upload: "up2" }] },
      ],
    },
    input: {
      account: "work",
      body: "Fixed.",
      ...on,
      public: true,
      status: "solved",
      ticket_id: 7,
      uploads: [{ file_name: "a.txt", upload: "up1" }],
    },
    otherwise: OTHER,
    plain: { body: "Fixed.", ...on, public: true, ticket_id: 7 },
  }),
  change({
    contract: contracts.applyMacro,
    describe: contracts.describeApplyMacro,
    expected: {
      body: {
        ticket: {
          comment: {
            html_body: "<p>Thanks!</p>",
            public: true,
            uploads: ["macro-file"],
          },
          email_ccs: [{ action: "put", user_id: 77 }],
          safe_update: true,
          status: "solved",
          tags: ["hardware", "thanked"],
          updated_stamp: "2026-12-02T10:00:00Z",
        },
      },
      line: 'Apply macro "Support" (3) to the Zendesk ticket "Printer jam" (7) of "ada@example.com": PUBLIC reply (HTML) "<p>Thanks!</p>" with "manual.pdf" (100), copied in "agent77@example.com", status "solved", add tags "thanked". It may mail them. As default account',
      paths: [
        ...TICKET,
        "GET /api/v2/tickets/7.json",
        "GET /api/v2/macros/3.json",
        "GET /api/v2/tickets/7/macros/3/apply.json",
        "GET /api/v2/macros/3/attachments.json",
        PEOPLE(77),
        "PUT /api/v2/tickets/7.json",
      ],
    },
    fields: {
      account,
      ...ons,
      incidents_now: [{ incidents_now: 1 }, { incidents_now: 14 }],
      changes: [{ changes: ['status "open"'] }],
      comment: [
        { comment: null },
        { comment: { ...comment, files: [] } },
        { comment: { ...comment, files: [{ id: 101, name: "manual.pdf" }] } },
        { comment: { ...comment, files: [{ id: 100, name: "prices.pdf" }] } },
        { comment: { ...comment, formatted: false } },
        { comment: { ...comment, public: false } },
        { comment: { ...comment, text: "Else" } },
      ],
      id: [{ id: 55 }],
      left_out: [],
      macro_name: [{ macro_name: "Else" }],
      ticket_id: [{ ticket_id: 55 }],
    },
    input: {
      changes: [
        'copied in "agent77@example.com"',
        'status "solved"',
        'add tags "thanked"',
      ],
      comment,
      id: 3,
      left_out: [],
      macro_name: "Support",
      ...on,
      ticket_id: 7,
    },
    otherwise: [...OTHER, { name: "Sales" }],
    plain: {
      changes: ['status "solved"'],
      comment,
      id: 3,
      left_out: [],
      macro_name: "Thank",
      ...on,
      ticket_id: 7,
    },
  }),
  change({
    contract: contracts.createUpload,
    describe: contracts.describeCreateUpload,
    expected: {
      body: undefined,
      line: 'Upload the file "a.txt" ("text/plain", 2 bytes, beginning "hi") to Zendesk. Anybody signed in there can open it by its address. As account "work"',
      paths: ["POST /api/v2/uploads.json?filename=a.txt"],
    },
    fields: {
      account,
      base64: [{ base64: "aGVsbG8=" }],
      content_type: [{ content_type: "text/html" }],
      file_name: [{ file_name: "b.txt" }],
    },
    input: {
      account: "work",
      base64: "aGk=",
      content_type: "text/plain",
      file_name: "a.txt",
    },
  }),
  change({
    contract: contracts.apiWrite,
    describe: contracts.describeApiWrite,
    expected: {
      body: {
        ids: [8],
        source_comment_is_public: false,
        target_comment: "Same jam",
        target_comment_is_public: true,
      },
      line: 'Zendesk: Merge "Again" (8) of "agent905@example.com" with "agent77@example.com", files "a.png, a.pdf (internal)" into "Printer jam" (7) of "ada@example.com": closes 8 (private), CCs its people on 7 (PUBLIC "Same jam"). No undo. As account "work"',
      paths: [
        ...TICKET,
        "GET /api/v2/tickets/8/comments.json?include_inline_images=true&page%5Bsize%5D=100&sort=created_at",
        "GET /api/v2/tickets/8.json",
        PEOPLE(905, 77, 42),
        "POST /api/v2/tickets/7/merge",
      ],
    },
    fields: {
      account,
      fields: [{ fields: { name: "Else" } }, { fields: { notes: "Else" } }],
      method: [
        {
          fields: { name: "New" },
          method: "POST",
          now: {},
          path: "/api/v2/organizations",
        },
      ],
      now: [{ now: { organization: "Else" } }],
      path: [{ path: "/api/v2/organizations/13" }],
    },
    input: {
      account: "work",
      fields: {
        merged_ticket_id: 8,
        source_comment_is_public: false,
        target_comment: "Same jam",
        target_comment_is_public: true,
      },
      method: "POST",
      now: {
        "copied in": "nobody",
        "merged copied in": "agent77@example.com",
        "merged files": "a.png, a.pdf (internal)",
        "merged requester": "agent905@example.com",
        "merged ticket": "Again",
        requester: "ada@example.com",
        ticket: "Printer jam",
      },
      path: "/api/v2/tickets/7/merge",
    },
    otherwise: [{ subject: "Another jam" }],
    plain: {
      fields: { details: "Paris" },
      method: "PUT",
      now: { organization: "Support" },
      path: "/api/v2/organizations/12",
    },
  }),
  change({
    contract: contracts.deleteApiToken,
    describe: contracts.describeDeleteApiToken,
    expected: {
      // Zendesk removes only a token that is off.
      body: { api_token: { active: false } },
      line: `Delete FOR GOOD the Zendesk API token "Support" (4), made "2026-01-01" by "ada@example.com" for "agent42@example.com", last used 2026-12-20: everything signing in with it stops at once. As account "work"`,
      paths: [
        TOKENS,
        `${PEOPLE(42)}&include_deleted=true`,
        "PUT /api/v2/api_tokens/4.json",
        "DELETE /api/v2/api_tokens/4.json",
      ],
    },
    fields: {
      account,
      assigned_to_now: [{ assigned_to_now: "di@example.com" }],
      created_now: [{ created_now: "2026-02-02" }],
      description_now: [{ description_now: "Else" }],
      id: [{ id: 55 }],
      last_used_now: [{ last_used_now: "2026-12-01" }],
      made_by_now: [{ made_by_now: "di@example.com" }],
    },
    input: {
      account: "work",
      assigned_to_now: "agent42@example.com",
      created_now: "2026-01-01",
      description_now: "Support",
      id: 4,
      // Used again since: the day alone is compared.
      last_used_now: "2026-12-20T01:00:00Z",
      made_by_now: "ada@example.com",
    },
    otherwise: [{ name: "Sales" }, { address: "grace@example.com" }],
  }),
  change({
    contract: contracts.deleteOAuthClient,
    describe: contracts.describeDeleteOAuthClient,
    expected: {
      body: undefined,
      line: `Delete FOR GOOD the Zendesk OAuth client "Support" ("agents", 9) of "Acme", made by "ada@example.com": everything signing in with it stops at once, iii too if it is iii's. As account "work"`,
      paths: [
        "GET /api/v2/oauth/clients/9.json",
        `${PEOPLE(901)}&include_deleted=true`,
        "DELETE /api/v2/oauth/clients/9.json",
      ],
    },
    fields: {
      account,
      company_now: [{ company_now: "Else" }],
      id: [{ id: 55 }],
      identifier_now: [{ identifier_now: "else" }],
      made_by_now: [{ made_by_now: "di@example.com" }],
      name_now: [{ name_now: "Else" }],
    },
    input: {
      account: "work",
      company_now: "Acme",
      id: 9,
      identifier_now: "agents",
      made_by_now: "ada@example.com",
      name_now: "Support",
    },
    otherwise: [{ name: "Sales" }, { address: "grace@example.com" }],
  }),
  change({
    contract: contracts.updateApiToken,
    describe: contracts.describeUpdateApiToken,
    expected: {
      body: { api_token: { active: false, description: "Support" } },
      line: 'Change the Zendesk API token "Support" (4): turn it OFF, so whatever uses it is cut off. Off for 60 days, Zendesk deletes it for good. As account "work"',
      paths: [TOKENS, "PUT /api/v2/api_tokens/4.json"],
    },
    fields: {
      account,
      active: [{ active: true }],
      description: [{ description: "Else" }],
      description_now: [{ description_now: "Else" }],
      id: [{ id: 55 }],
    },
    input: {
      account: "work",
      active: false,
      description_now: "Support",
      id: 4,
    },
    otherwise: [{ name: "Sales" }],
  }),
  change({
    contract: contracts.updateOAuthClient,
    describe: contracts.describeUpdateOAuthClient,
    expected: {
      body: {
        client: {
          company: "Acme",
          name: "Support",
          redirect_uri: ["https://new.example.com/back"],
          scope: "tickets:read",
        },
      },
      line: 'Change the Zendesk OAuth client "Support" (9): send sign-ins to "https://new.example.com/back", NO LONGER to "https://old.example.com/back", where they then fail. Zendesk may reset its kind and which agent it acts as. As account "work"',
      paths: [
        "GET /api/v2/oauth/clients/9.json",
        "PUT /api/v2/oauth/clients/9.json",
      ],
    },
    fields: {
      account,
      id: [{ id: 55 }],
      name: [{ name: "Else" }],
      name_now: [{ name_now: "Else" }],
      redirect_uris: [{ redirect_uris: ["https://else.example.com/"] }],
      redirect_uris_now: [{ redirect_uris_now: ["https://else.example.com/"] }],
    },
    input: {
      account: "work",
      id: 9,
      name_now: "Support",
      redirect_uris: ["https://new.example.com/back"],
      redirect_uris_now: ["https://old.example.com/back"],
    },
    otherwise: [{ name: "Sales" }],
  }),
  change({
    contract: contracts.revokeOAuthToken,
    describe: contracts.describeRevokeOAuthToken,
    expected: {
      body: undefined,
      line: 'End the sign-in of "ada@example.com" through "Support" at Zendesk (12): that app can no longer act for them until they sign in again. When it is connect\'s, this account has to sign in again too. As account "work"',
      paths: [
        "GET /api/v2/oauth/tokens.json?page=1&per_page=100",
        `${PEOPLE(901)}&include_deleted=true`,
        "GET /api/v2/oauth/clients/9.json",
        "DELETE /api/v2/oauth/tokens/12.json",
      ],
    },
    fields: {
      account,
      client_name: [{ client_name: "Else" }],
      id: [{ id: 55 }],
      user_email: [{ user_email: "di@example.com" }],
    },
    input: {
      account: "work",
      client_name: "Support",
      id: 12,
      user_email: "ada@example.com",
    },
    otherwise: [{ name: "Sales" }, { address: "grace@example.com" }],
  }),
];
