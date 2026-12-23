// What every change goes through once the person approved it: that the id still names what they
// read, and the words they read. An id says nothing to a person, so each call carries the name,
// and nothing is changed when Trello calls it otherwise.
import { Effect, Schema } from "effect";

import { NotWhatWasApproved } from "./fields.ts";
import { service } from "./service.ts";

type What = NotWhatWasApproved["what"];

/** Whose thing a call names, and the name the person read. */
interface Approved {
  readonly account?: string | undefined;
  readonly id: string;
  readonly name: string;
}

const Named = Schema.Struct({ id: Schema.String, name: Schema.String });

/** Hands on Trello's own id for the thing, which some requests want in place of a short link. */
const heldTo =
  (what: What, { id, name }: Approved) =>
  (found: typeof Named.Type) =>
    found.name === name
      ? Effect.succeed(found.id)
      : Effect.fail(new NotWhatWasApproved({ approved: name, id, what }));

export const isBoard = (approved: Approved) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { board: approved.id },
      path: "/1/boards/{board}",
      query: { fields: "name" },
    })
    .pipe(service.as(Named), Effect.flatMap(heldTo("board", approved)));

export const isList = (approved: Approved) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { list: approved.id },
      path: "/1/lists/{list}",
      query: { fields: "name" },
    })
    .pipe(service.as(Named), Effect.flatMap(heldTo("list", approved)));

export const isCard = (approved: Approved) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { card: approved.id },
      path: "/1/cards/{card}",
      query: { fields: "name" },
    })
    .pipe(service.as(Named), Effect.flatMap(heldTo("card", approved)));

export const isChecklist = (approved: Approved) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { checklist: approved.id },
      path: "/1/checklists/{checklist}",
      query: { checkItems: "none", fields: "name" },
    })
    .pipe(service.as(Named), Effect.flatMap(heldTo("checklist", approved)));

export const isCheckItem = (approved: Approved & { readonly card: string }) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { card: approved.card, item: approved.id },
      path: "/1/cards/{card}/checkItem/{item}",
      query: { fields: "name" },
    })
    .pipe(
      service.as(Named),
      Effect.flatMap(heldTo("checklist item", approved))
    );

export const isAttachment = (approved: Approved & { readonly card: string }) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { attachment: approved.id, card: approved.card },
      path: "/1/cards/{card}/attachments/{attachment}",
      query: { fields: "name" },
    })
    .pipe(service.as(Named), Effect.flatMap(heldTo("attachment", approved)));

/** A Workspace by the name people call it; Trello's own `name` for it is a short one. */
export const isWorkspace = (approved: Approved) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { workspace: approved.id },
      path: "/1/organizations/{workspace}",
      query: { fields: "displayName" },
    })
    .pipe(
      service.as(
        Schema.Struct({ displayName: Schema.String, id: Schema.String })
      ),
      Effect.map(({ displayName, id }) => ({ id, name: displayName })),
      Effect.flatMap(heldTo("workspace", approved))
    );

/** Words as they are: quoted, so a quote or a line break in them cannot be misread. */
export const quoted = (text: string) => JSON.stringify(text);

/** Which account a call acts for, as the person approving it reads it. */
export const asAccount = (account: string | undefined) =>
  account === undefined ? "the default account" : `account ${account}`;

/** What a call changes, as the person reads it, only what was given: `rename it to "Home"`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts.filter((part) => part !== undefined && part !== false).join(", ");
