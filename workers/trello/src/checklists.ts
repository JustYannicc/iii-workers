// The checklists of a card and their items. Every change waits for the person's approval, then
// checks the card, checklist or item is the one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  asAsked,
  cardOf,
  isCard,
  isCheckItem,
  isChecklist,
  listing,
  placed,
  quoted,
} from "./approved.ts";
import {
  CheckItem,
  Checklist,
  createCheckItem,
  createChecklist,
  deleteCheckItem,
  deleteChecklist,
  describeCreateCheckItem,
  describeCreateChecklist,
  describeDeleteCheckItem,
  describeDeleteChecklist,
  describeUpdateCheckItem,
  fieldsOf,
  listChecklists,
  updateCheckItem,
} from "./contracts.ts";
import { note, service } from "./service.ts";

export const listChecklistsLive = implement(
  listChecklists,
  ({ account, card_id }) =>
    note({ card_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "GET",
          params: { card: card_id },
          path: "/1/cards/{card}/checklists",
          query: { checkItem_fields: fieldsOf(CheckItem), fields: "name" },
        })
      ),
      service.as(Schema.Array(Checklist)),
      Effect.tap((checklists) => note({ checklists: checklists.length })),
      Effect.map((checklists) => ({ checklists }))
    )
);

/** A new checklist, which Trello may answer without the items it does not have yet. */
const NewChecklist = Schema.Struct({
  ...Checklist.fields,
  checkItems: Schema.optionalKey(Checklist.fields.checkItems),
});

export const createChecklistLive = implement(
  createChecklist,
  ({ name, pos, ...card }) =>
    Effect.gen(function* creating() {
      yield* requirePersonApproval(createChecklist);
      yield* note({ card_id: card.card_id });
      yield* isCard(card);
      const made = yield* service
        .send({
          account: card.account,
          body: given({ name, pos }),
          method: "POST",
          params: { card: card.card_id },
          path: "/1/cards/{card}/checklists",
        })
        .pipe(service.as(NewChecklist));
      yield* note({ checklist_id: made.id });
      yield* asAsked("checklist", made.id, { name: [name, made.name] }, "made");
      return { ...made, checkItems: made.checkItems ?? [] };
    })
);

export const deleteChecklistLive = implement(
  deleteChecklist,
  ({ id, name_now, ...card }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteChecklist);
      yield* note({ checklist_id: id });
      yield* isChecklist({ ...card, id, name: name_now });
      yield* service.send({
        account: card.account,
        method: "DELETE",
        params: { checklist: id },
        path: "/1/checklists/{checklist}",
      });
      return { id };
    })
);

/** Trello's word for a ticked item, or an unticked one. */
const stateOf = (checked: boolean) => (checked ? "complete" : "incomplete");

export const createCheckItemLive = implement(
  createCheckItem,
  ({ checked, checklist_id, checklist_name, name, pos, ...card }) =>
    Effect.gen(function* creating() {
      yield* requirePersonApproval(createCheckItem);
      yield* note({ checklist_id });
      yield* isChecklist({ ...card, id: checklist_id, name: checklist_name });
      const made = yield* service
        .send({
          account: card.account,
          body: given({ checked, name, pos }),
          method: "POST",
          params: { checklist: checklist_id },
          path: "/1/checklists/{checklist}/checkItems",
        })
        .pipe(service.as(CheckItem));
      yield* asAsked(
        "checklist item",
        made.id,
        {
          name: [name, made.name],
          state: [stateOf(checked ?? false), made.state],
        },
        "made"
      );
      return made;
    })
);

export const updateCheckItemLive = implement(
  updateCheckItem,
  ({ checked, id, name, name_now, pos, ...card }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateCheckItem);
      yield* note({ card_id: card.card_id });
      yield* isCheckItem({ ...card, id, name: name_now });
      const state = checked === undefined ? undefined : stateOf(checked);
      const changed = yield* service
        .send({
          account: card.account,
          body: given({ name, pos, state }),
          method: "PUT",
          params: { card: card.card_id, item: id },
          path: "/1/cards/{card}/checkItem/{item}",
        })
        .pipe(service.as(CheckItem));
      yield* asAsked("checklist item", id, {
        name: [name, changed.name],
        state: [state, changed.state],
      });
      return changed;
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

export const describeCreateChecklistLive = implementDescription(
  describeCreateChecklist,
  ({ account, name, pos, ...card }: typeof createChecklist.input.Type) =>
    `Add the checklist ${quoted(name)} to ${cardOf(card)}${placed(pos)}, as ${asAccount(account)}`
);

export const describeDeleteChecklistLive = implementDescription(
  describeDeleteChecklist,
  ({ account, id, name_now, ...card }: typeof deleteChecklist.input.Type) =>
    `Delete the checklist ${quoted(name_now)} (${id}) of ${cardOf(card)} for good, as ${asAccount(account)}, with its items, for everyone on the board`
);

export const describeCreateCheckItemLive = implementDescription(
  describeCreateCheckItem,
  ({
    account,
    checked,
    checklist_id,
    checklist_name,
    name,
    pos,
    ...card
  }: typeof createCheckItem.input.Type) =>
    `Add the ${checked === true ? "ticked item" : "item"} ${quoted(name)} to the checklist ${quoted(checklist_name)} (${checklist_id}) of ${cardOf(card)}${placed(pos)}, as ${asAccount(account)}`
);

export const describeUpdateCheckItemLive = implementDescription(
  describeUpdateCheckItem,
  ({
    account,
    checked,
    id,
    name,
    name_now,
    pos,
    ...card
  }: typeof updateCheckItem.input.Type) =>
    `Change the checklist item ${quoted(name_now)} (${id}) of ${cardOf(card)}, as ${asAccount(account)}: ${listing(
      checked !== undefined && (checked ? "tick it" : "untick it"),
      name !== undefined && `reword it to ${quoted(name)}`,
      pos !== undefined && `put it ${pos === "top" ? "first" : "last"}`
    )}`
);

export const describeDeleteCheckItemLive = implementDescription(
  describeDeleteCheckItem,
  ({ account, id, name_now, ...card }: typeof deleteCheckItem.input.Type) =>
    `Delete the checklist item ${quoted(name_now)} (${id}) of ${cardOf(card)} for good, as ${asAccount(account)}, for everyone on the board`
);

export const checklistsLive = [
  listChecklistsLive,
  createChecklistLive,
  deleteChecklistLive,
  createCheckItemLive,
  updateCheckItemLive,
  deleteCheckItemLive,
  describeCreateChecklistLive,
  describeDeleteChecklistLive,
  describeCreateCheckItemLive,
  describeUpdateCheckItemLive,
  describeDeleteCheckItemLive,
] as const;
