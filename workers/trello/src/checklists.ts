// The checklists of a card. Deleting one waits for the person's approval, then checks it is the one
// they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAsked, isChecklist } from "./approved.ts";
import {
  CheckItem,
  Checklist,
  createChecklist,
  deleteChecklist,
  describeDeleteChecklist,
  fieldsOf,
  listChecklists,
} from "./contracts.ts";
import { cardOf } from "./lines.ts";
import { note, service } from "./service.ts";
import { fitted, quoted } from "./words.ts";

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
  ({ account, card_id, name, pos }) =>
    Effect.gen(function* creating() {
      yield* note({ card_id });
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

export const describeDeleteChecklistLive = implementDescription(
  describeDeleteChecklist,
  ({ account, id, name_now, ...card }: typeof deleteChecklist.input.Type) =>
    fitted(
      (most) =>
        `Delete the checklist ${quoted(name_now, most)} of ${cardOf(card, most)} for good, with its items, for everyone on the board`,
      account,
      id
    )
);

export const checklistsLive = [
  listChecklistsLive,
  createChecklistLive,
  deleteChecklistLive,
  describeDeleteChecklistLive,
] as const;
