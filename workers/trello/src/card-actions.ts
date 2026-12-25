/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What one of Trello's actions says happened to a card
// (https://developer.atlassian.com/cloud/trello/guides/rest-api/action-types/). An action's `data`
// names cards, lists and people and quotes comments: only its ids, two switches and the names of the
// fields that changed are read, so no word goes further than this file.
import { Effect, Schema } from "effect";

import type { CardChanged } from "./event-contracts.ts";
import { UtcTime } from "./trello-time.ts";

/** Trello's ids: 24 hexadecimal digits, which can hold no word of anybody's. */
export const TrelloId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{24}$/u)
);

/** A field worth reading a record without: absent when Trello leaves it out or gives it oddly. */
export const ifReadable = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(
    Schema.UndefinedOr(schema).pipe(
      Schema.catchDecoding(() => Effect.succeedSome(undefined))
    )
  );

const Named = Schema.Struct({ id: TrelloId });

// What an update replaced, by the name of the field.
const Old = Schema.Record(Schema.String, Schema.Json);

const Action = Schema.Struct({
  data: Schema.Struct({
    board: ifReadable(Named),
    card: Schema.Struct({ id: TrelloId, idList: ifReadable(TrelloId) }),
    list: ifReadable(Named),
    listAfter: ifReadable(Named),
    listBefore: ifReadable(Named),
    old: ifReadable(Old),
  }),
  date: UtcTime,
  id: TrelloId,
  idMemberCreator: ifReadable(TrelloId),
  type: Schema.String,
});
export type Action = typeof Action.Type;

export const actionIn = Schema.decodeUnknownOption(Action);

export const Traces = Schema.Struct({
  date: ifReadable(UtcTime),
  id: ifReadable(TrelloId),
});
/** What is left to go by of an action that cannot be read whole. */
export const tracesIn = Schema.decodeUnknownOption(Traces);

type Kind = CardChanged["kind"];

/** Each type asked for that means one thing. */
const KINDS = new Map<string, Kind>([
  ["addAttachmentToCard", "changed"],
  ["addChecklistToCard", "changed"],
  ["addMemberToCard", "changed"],
  ["commentCard", "commented"],
  ["convertToCardFromCheckItem", "created"],
  ["copyCard", "created"],
  ["createCard", "created"],
  ["deleteAttachmentFromCard", "changed"],
  ["deleteCard", "deleted"],
  ["emailCard", "created"],
  ["moveCardFromBoard", "left"],
  ["moveCardToBoard", "moved"],
  ["removeChecklistFromCard", "changed"],
  ["removeMemberFromCard", "changed"],
  ["updateCheckItemStateOnCard", "changed"],
]);
const UPDATE = "updateCard";

/** The `filter` of a request for a board's actions: only what is about cards. */
export const CARD_ACTIONS = [...KINDS.keys(), UPDATE].join(",");

/** What an update did, by the fields it replaced; nothing for a card dragged up or down its list. */
const updateKind = (old: typeof Old.Type = {}): Kind | undefined => {
  if (old.closed === false) {
    return "archived";
  }
  if (old.closed === true) {
    return "restored";
  }
  if (old.dueComplete === false) {
    return "done";
  }
  if ("idList" in old) {
    return "moved";
  }
  return Object.keys(old).join(",") === "pos" ? undefined : "changed";
};

/** Whose look it is: the account's name on Connections, and the person's id at Trello. */
export interface Who {
  readonly account: string;
  readonly user: string;
}

/** A writable copy of a read-only shape, filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The event of an action read from a board, or none for what is no change of a card's. */
export const eventOf = (
  { data, date, id, idMemberCreator, type }: Action,
  board: string,
  { account, user }: Who
): readonly CardChanged[] => {
  const kind = type === UPDATE ? updateKind(data.old) : KINDS.get(type);
  if (kind === undefined) {
    return [];
  }
  const event: Mutable<CardChanged> = {
    account,
    at: date,
    board_id: data.board?.id ?? board,
    card_id: data.card.id,
    event_id: `${account}/${data.card.id}/${id}`,
    kind,
  };
  const list = data.listAfter?.id ?? data.list?.id ?? data.card.idList;
  if (list !== undefined) {
    event.list_id = list;
  }
  if (idMemberCreator !== undefined) {
    event.by_account = idMemberCreator === user;
  }
  if (kind === "moved" && data.listBefore !== undefined) {
    event.from_list_id = data.listBefore.id;
  }
  if (kind === "commented") {
    event.comment_id = id;
  }
  return [event];
};
