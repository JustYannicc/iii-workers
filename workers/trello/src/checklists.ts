// The checklists of a card and their items. Every change waits for the person's approval, then
// checks the card, checklist or item is the one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  isCard,
  isCheckItem,
  isChecklist,
  listing,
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
  ({ account, card_id, card_name, name, pos }) =>
    Effect.gen(function* creating() {
      yield* requirePersonApproval(createChecklist);
      yield* note({ card_id });
      yield* isCard({ account, id: card_id, name: card_name });
      const made = yield* service
        .send({
          account,
          body: given({ name, pos }),
          method: "POST",
          params: { card: card_id },
          path: "/1/cards/{card}/checklists",
        })
        .pipe(service.as(NewChecklist));
      yield* note({ checklist_id: made.id });
      return { ...made, checkItems: made.checkItems ?? [] };
    })
);

export const deleteChecklistLive = implement(
  deleteChecklist,
  ({ account, id, name_now }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteChecklist);
      yield* note({ checklist_id: id });
      yield* isChecklist({ account, id, name: name_now });
      yield* service.send({
        account,
        method: "DELETE",
        params: { checklist: id },
        path: "/1/checklists/{checklist}",
      });
      return { id };
    })
);

export const createCheckItemLive = implement(
  createCheckItem,
  ({ account, checked, checklist_id, checklist_name, name, pos }) =>
    Effect.gen(function* creating() {
      yield* requirePersonApproval(createCheckItem);
      yield* note({ checklist_id });
      yield* isChecklist({ account, id: checklist_id, name: checklist_name });
      return yield* service
        .send({
          account,
          body: given({ checked, name, pos }),
          method: "POST",
          params: { checklist: checklist_id },
          path: "/1/checklists/{checklist}/checkItems",
        })
        .pipe(service.as(CheckItem));
    })
);

/** Trello's word for a ticked item, or an unticked one. */
const stateOf = (checked: boolean) => (checked ? "complete" : "incomplete");

export const updateCheckItemLive = implement(
  updateCheckItem,
  ({ account, card_id, checked, id, name, name_now, pos }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateCheckItem);
      yield* note({ card_id });
      yield* isCheckItem({ account, card: card_id, id, name: name_now });
      return yield* service
        .send({
          account,
          body: given({
            name,
            pos,
            state: checked === undefined ? undefined : stateOf(checked),
          }),
          method: "PUT",
          params: { card: card_id, item: id },
          path: "/1/cards/{card}/checkItem/{item}",
        })
        .pipe(service.as(CheckItem));
    })
);

export const deleteCheckItemLive = implement(
  deleteCheckItem,
  ({ account, card_id, id, name_now }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteCheckItem);
      yield* note({ card_id });
      yield* isCheckItem({ account, card: card_id, id, name: name_now });
      yield* service.send({
        account,
        method: "DELETE",
        params: { card: card_id, item: id },
        path: "/1/cards/{card}/checkItem/{item}",
      });
      return { id };
    })
);

export const describeCreateChecklistLive = implementDescription(
  describeCreateChecklist,
  ({ account, card_id, card_name, name }: typeof createChecklist.input.Type) =>
    `Add the checklist ${quoted(name)} to the Trello card ${quoted(card_name)} (${card_id}), as ${asAccount(account)}`
);

export const describeDeleteChecklistLive = implementDescription(
  describeDeleteChecklist,
  ({ account, id, name_now }: typeof deleteChecklist.input.Type) =>
    `Delete the Trello checklist ${quoted(name_now)} (${id}) for good, as ${asAccount(account)}, with its items, for everyone on the board`
);

export const describeCreateCheckItemLive = implementDescription(
  describeCreateCheckItem,
  ({
    account,
    checked,
    checklist_id,
    checklist_name,
    name,
  }: typeof createCheckItem.input.Type) =>
    `Add the ${checked === true ? "ticked item" : "item"} ${quoted(name)} to the Trello checklist ${quoted(checklist_name)} (${checklist_id}), as ${asAccount(account)}`
);

export const describeUpdateCheckItemLive = implementDescription(
  describeUpdateCheckItem,
  ({
    account,
    card_id,
    checked,
    name,
    name_now,
    pos,
  }: typeof updateCheckItem.input.Type) =>
    `Change the checklist item ${quoted(name_now)} of Trello card ${card_id}, as ${asAccount(account)}: ${listing(
      checked !== undefined && (checked ? "tick it" : "untick it"),
      name !== undefined && `reword it to ${quoted(name)}`,
      pos !== undefined && `put it ${pos === "top" ? "first" : "last"}`
    )}`
);

export const describeDeleteCheckItemLive = implementDescription(
  describeDeleteCheckItem,
  ({ account, card_id, name_now }: typeof deleteCheckItem.input.Type) =>
    `Delete the checklist item ${quoted(name_now)} of Trello card ${card_id} for good, as ${asAccount(account)}, for everyone on the board`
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
