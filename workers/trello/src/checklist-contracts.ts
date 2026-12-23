// The checklists of a card: read, added and removed, and their items added, ticked, reworded and
// removed, each change on the person's approval of exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ChangeFailure, SendFailure } from "./failures.ts";
import {
  account,
  ASKS,
  changesSomething,
  Done,
  Failure,
  nameNow,
  onCard,
  optional,
  position,
} from "./fields.ts";
import { Checklist, CheckItem } from "./shapes.ts";

const text = Schema.NonEmptyString.check(Schema.isMaxLength(16_384));

/** One item, by its card and board, its id and what it says now. */
const onItem = {
  ...onCard,
  id: Id.annotate({ description: "The item, from trello::checklists::list." }),
  name_now: nameNow("item"),
};

export const listChecklists = defineFunction({
  description:
    "Reads the checklists of a Trello card, with their items and which are ticked.",
  error: Failure,
  id: "trello::checklists::list",
  input: Schema.Struct({ account, card_id: onCard.card_id }),
  output: Schema.Struct({ checklists: Schema.Array(Checklist) }),
  readOnly: true,
});

export const createChecklist = defineFunction({
  approvalDescribe: describeId({ id: "trello::checklists::create" }),
  description: `Adds an empty checklist to a Trello card; trello::check-items::create fills it. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::checklists::create",
  input: Schema.Struct({
    ...onCard,
    name: text.annotate({ description: "The checklist's title." }),
    pos: position,
  }),
  onBehalf: "sends",
  output: Checklist,
});

export const deleteChecklist = defineFunction({
  approvalDescribe: describeId({ id: "trello::checklists::delete" }),
  description:
    "Deletes a checklist of a Trello card for good, with its items, for everyone on the board. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "trello::checklists::delete",
  input: Schema.Struct({ ...onCard, id: Id, name_now: nameNow("checklist") }),
  onBehalf: "sends",
  output: Done,
});

export const createCheckItem = defineFunction({
  approvalDescribe: describeId({ id: "trello::check-items::create" }),
  description: `Adds an item to a checklist of a Trello card. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::check-items::create",
  input: Schema.Struct({
    ...onCard,
    checked: optional(Schema.Boolean, "Whether it starts ticked."),
    checklist_id: Id,
    checklist_name: nameNow("checklist"),
    name: text.annotate({ description: "What the item says." }),
    pos: position,
  }),
  onBehalf: "sends",
  output: CheckItem,
});

export const updateCheckItem = defineFunction({
  approvalDescribe: describeId({ id: "trello::check-items::update" }),
  description: `Ticks an item of a Trello card's checklist, unticks it, or changes what it says or its place. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::check-items::update",
  input: Schema.Struct({
    ...onItem,
    checked: optional(Schema.Boolean, "true ticks it, false unticks it."),
    name: optional(text, "What the item says from now on."),
    pos: position,
  }).check(changesSomething("checked", "name", "pos")),
  onBehalf: "sends",
  output: CheckItem,
});

export const deleteCheckItem = defineFunction({
  approvalDescribe: describeId({ id: "trello::check-items::delete" }),
  description:
    "Deletes an item of a Trello card's checklist for good, for everyone on the board. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "trello::check-items::delete",
  input: Schema.Struct(onItem),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateChecklist = describeContract(createChecklist);
export const describeDeleteChecklist = describeContract(deleteChecklist);
export const describeCreateCheckItem = describeContract(createCheckItem);
export const describeUpdateCheckItem = describeContract(updateCheckItem);
export const describeDeleteCheckItem = describeContract(deleteCheckItem);
