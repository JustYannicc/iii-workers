// The items of a card's checklists. What runs refuses first what Trello would tell someone of: an
// assignment and a mention. What asks waits for the person's approval, then checks the item is the
// one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  asAsked,
  cardOf,
  isCheckItem,
  listing,
  quoted,
} from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  CheckItem,
  createCheckItem,
  deleteCheckItem,
  describeDeleteCheckItem,
  describeUpdateCheckItemTelling,
  updateCheckItem,
  updateCheckItemTelling,
} from "./contracts.ts";
import { note, service } from "./service.ts";
import { membersOn } from "./who.ts";

/** Trello's word for a ticked item, or an unticked one. */
const stateOf = (checked: boolean) =>
  checked ? ("complete" as const) : ("incomplete" as const);

/** Whether a text mentions someone as Trello reads it: an @ before a name, not inside an address. */
const MENTIONS = /(?:^|[^\p{L}\p{N}_])@[\p{L}\p{N}_]/u;

/** A moment in one form, so that Trello's milliseconds are no difference. */
const momentOf = (due: string | null | undefined) => {
  const ms = Date.parse(due ?? "");
  return Number.isNaN(ms) ? due : new Date(ms).toISOString();
};

/** Refuses what Trello tells someone of, whoever the item is assigned to. */
const tellsNobody = (
  {
    name,
    username,
  }: {
    readonly name?: string | undefined;
    readonly username?: string | null | undefined;
  },
  item: { readonly id?: string } = {}
) => {
  const refused = (reason: AsksFirst["reason"]) =>
    Effect.fail(
      new AsksFirst({ ...item, function_id: updateCheckItemTelling.id, reason })
    );
  if (username !== undefined) {
    return refused("assigns");
  }
  return name !== undefined && MENTIONS.test(name)
    ? refused("mentions")
    : Effect.void;
};

export const createCheckItemLive = implement(
  createCheckItem,
  ({ account, checked, checklist_id, due, name, pos, username }) =>
    Effect.gen(function* creating() {
      yield* note({ checklist_id });
      yield* tellsNobody({ name, username });
      const made = yield* service
        .send({
          account,
          body: given({ checked, due, name, pos }),
          method: "POST",
          params: { checklist: checklist_id },
          path: "/1/checklists/{checklist}/checkItems",
        })
        .pipe(service.as(CheckItem));
      yield* asAsked(
        "checklist item",
        made.id,
        {
          due: [momentOf(due), momentOf(made.due)],
          name: [name, made.name],
          state: [stateOf(checked ?? false), made.state],
        },
        "made"
      );
      return made;
    })
);

/** Sends what changes and holds Trello's answer to it. */
const sendChange = Effect.fnUntraced(function* sendChange(
  account: string | undefined,
  card: string,
  id: string,
  changes: {
    readonly due?: string | null | undefined;
    /** Empty for nobody. */
    readonly idMember?: string | undefined;
    readonly name?: string | undefined;
    readonly pos?: "top" | "bottom" | undefined;
    readonly state?: "complete" | "incomplete" | undefined;
  }
) {
  const changed = yield* service
    .send({
      account,
      body: given(changes),
      method: "PUT",
      params: { card, item: id },
      path: "/1/cards/{card}/checkItem/{item}",
    })
    .pipe(
      service.as(
        Schema.Struct({
          ...CheckItem.fields,
          idMember: Schema.optionalKey(Schema.NullOr(Schema.String)),
        })
      )
    );
  const { idMember, ...item } = changed;
  yield* asAsked("checklist item", id, {
    due: [momentOf(changes.due), momentOf(item.due)],
    member: [changes.idMember, idMember],
    name: [changes.name, item.name],
    state: [changes.state, item.state],
  });
  return item;
});

export const updateCheckItemLive = implement(
  updateCheckItem,
  ({ account, card_id, checked, id, username, ...changes }) =>
    Effect.gen(function* updating() {
      yield* note({ card_id });
      yield* tellsNobody({ name: changes.name, username }, { id });
      const state = checked === undefined ? undefined : stateOf(checked);
      return yield* sendChange(account, card_id, id, { ...changes, state });
    })
);

export const updateCheckItemTellingLive = implement(
  updateCheckItemTelling,
  ({ due, id, name, name_now, username, ...card }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateCheckItemTelling);
      yield* note({ card_id: card.card_id });
      const { account, card_id } = card;
      const { idBoard } = yield* isCheckItem({ ...card, id, name: name_now });
      const usernames =
        username === undefined || username === null ? [] : [username];
      const [found] = yield* membersOn(account, idBoard, usernames);
      // An empty idMember is nobody; none leaves it as it is.
      const idMember = username === null ? "" : found;
      return yield* sendChange(account, card_id, id, { due, idMember, name });
    })
);

export const deleteCheckItemLive = implement(
  deleteCheckItem,
  ({ id, name_now, ...card }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteCheckItem);
      yield* note({ card_id: card.card_id });
      yield* isCheckItem({ ...card, id, name: name_now });
      yield* service.send({
        account: card.account,
        method: "DELETE",
        params: { card: card.card_id, item: id },
        path: "/1/cards/{card}/checkItem/{item}",
      });
      return { id };
    })
);

/** Who an item goes to, as the person reads it. */
const assigning = (username: string | null) =>
  username === null
    ? "take it from whoever it is assigned to"
    : `assign it to ${username}`;

export const describeUpdateCheckItemTellingLive = implementDescription(
  describeUpdateCheckItemTelling,
  ({
    account,
    due,
    id,
    name,
    name_now,
    username,
    ...card
  }: typeof updateCheckItemTelling.input.Type) =>
    `Change the checklist item ${quoted(name_now)} (${id}) of ${cardOf(card)}, as ${asAccount(account)}: ${listing(
      username !== undefined && assigning(username),
      name !== undefined && `reword it to ${quoted(name)}`,
      due !== undefined &&
        (due === null ? "take its date away" : `make it due ${due}`)
    )}. Whoever it is assigned to or mentions is told`
);

export const describeDeleteCheckItemLive = implementDescription(
  describeDeleteCheckItem,
  ({ account, id, name_now, ...card }: typeof deleteCheckItem.input.Type) =>
    `Delete the checklist item ${quoted(name_now)} (${id}) of ${cardOf(card)} for good, as ${asAccount(account)}, for everyone on the board`
);

export const checkItemsLive = [
  createCheckItemLive,
  updateCheckItemLive,
  updateCheckItemTellingLive,
  deleteCheckItemLive,
  describeUpdateCheckItemTellingLive,
  describeDeleteCheckItemLive,
] as const;
