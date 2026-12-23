// The items of a card's checklists. What runs refuses first what Trello would tell someone of: an
// assignment and a mention. What asks waits for the person's approval, then checks the item is the
// one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAsked,
  handedBack,
  heldTo,
  isCheckItem,
  momentOf,
  wordsBefore,
} from "./approved.ts";
import type { Before } from "./approved.ts";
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
import { cardOf, checkItemLine, orRefused } from "./lines.ts";
import { mentionsIn } from "./mentions.ts";
import { note, service } from "./service.ts";
import { memberCalled, membersOn } from "./who.ts";
import { fitted, quoted } from "./words.ts";

/** Trello's word for a ticked item, or an unticked one. */
const stateOf = (checked: boolean) =>
  checked ? ("complete" as const) : ("incomplete" as const);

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
  return name !== undefined && mentionsIn(name).length > 0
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
  },
  before: Before = {}
) {
  const changed = yield* service
    .send({
      account,
      body: given(changes),
      method: "PUT",
      params: { card, item: id },
      path: "/1/cards/{card}/checkItem/{item}",
    })
    .pipe(service.as(CheckItem));
  const compared = {
    due: [momentOf(changes.due), momentOf(changed.due)],
    member: [changes.idMember, changed.idMember],
    name: [changes.name, changed.name],
    state: [changes.state, changed.state],
  } as const;
  // Whose it is now is what the person approved, so another there is a failure whatever else changed.
  if (
    changes.idMember !== undefined &&
    changes.idMember !== (changed.idMember ?? "")
  ) {
    yield* asAsked("checklist item", id, compared);
  }
  return yield* handedBack("checklist item", id, changed, before, compared);
});

export const updateCheckItemLive = implement(
  updateCheckItem,
  ({ account, card_id, checked, id, username, ...changes }) =>
    Effect.gen(function* updating() {
      yield* note({ card_id });
      yield* tellsNobody({ name: changes.name, username }, { id });
      const state = checked === undefined ? undefined : stateOf(checked);
      const before = yield* wordsBefore(
        changes,
        ["due", "name"],
        service
          .send({
            account,
            method: "GET",
            params: { card: card_id, item: id },
            path: "/1/cards/{card}/checkItem/{item}",
            query: { fields: "due,name" },
          })
          .pipe(
            service.as(
              Schema.Struct({
                due: CheckItem.fields.due,
                name: Schema.String,
              })
            ),
            // Trello may leave the date of an item without one out.
            Effect.map(({ due = null, name }) => ({ due, name }))
          )
      );
      return yield* sendChange(
        account,
        card_id,
        id,
        { ...changes, state },
        before
      );
    })
);

/** Fails unless the item is whose the call says; Trello leaving it out is no answer. */
const isTheirs = Effect.fnUntraced(function* isTheirs(
  account: string | undefined,
  item: string,
  idMember: string | null | undefined,
  username: string | null
) {
  const holds =
    username === null || idMember === null || idMember === undefined
      ? idMember === null && username === null
      : (yield* memberCalled(account, username)) === idMember;
  yield* heldTo("checklist item", item, holds, "other_members");
});

export const updateCheckItemTellingLive = implement(
  updateCheckItemTelling,
  ({ due, id, name, name_now, username, username_now, ...card }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateCheckItemTelling);
      yield* note({ card_id: card.card_id });
      const { account, card_id } = card;
      const there = yield* isCheckItem({ ...card, id, name: name_now });
      if (username_now !== undefined) {
        yield* isTheirs(account, id, there.idMember, username_now);
      }
      const usernames =
        username === undefined || username === null ? [] : [username];
      const [found] = yield* membersOn(account, there.idBoard, usernames);
      // An empty idMember is nobody; none leaves it as it is.
      const idMember = username === null ? "" : found;
      return yield* sendChange(
        account,
        card_id,
        id,
        { due, idMember, name },
        yield* wordsBefore(
          { due, name },
          ["due", "name"],
          Effect.succeed({ due: there.due ?? null, name: name_now })
        )
      );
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

export const describeUpdateCheckItemTellingLive = implementDescription(
  describeUpdateCheckItemTelling,
  orRefused(checkItemLine)
);

export const describeDeleteCheckItemLive = implementDescription(
  describeDeleteCheckItem,
  ({ account, id, name_now, ...card }: typeof deleteCheckItem.input.Type) =>
    fitted(
      (most) =>
        `Delete the checklist item ${quoted(name_now, most)} of ${cardOf(card, most)} for good, for everyone on the board`,
      account,
      id
    )
);

export const checkItemsLive = [
  createCheckItemLive,
  updateCheckItemLive,
  updateCheckItemTellingLive,
  deleteCheckItemLive,
  describeUpdateCheckItemTellingLive,
  describeDeleteCheckItemLive,
] as const;
