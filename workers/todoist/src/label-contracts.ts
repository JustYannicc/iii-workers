// The person's own labels. Making and changing one can be taken back, so both run
// (`onBehalf: "nobody_else"`), though a task others share may carry it. Deleting one takes it off
// every such task for good: only on the person's approval of exactly that call
// (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import {
  account,
  ById,
  changesSomething,
  Color,
  Done,
  Failure,
  HANDS_BACK,
  nameNow,
  optional,
  replaced,
  SendFailure,
} from "./fields.ts";
import { Label } from "./shapes.ts";

const LabelName = Schema.NonEmptyString.check(Schema.isMaxLength(128));

const looks = {
  color: optional(Color, "The label's color."),
  is_favorite: optional(
    Schema.Boolean,
    "Whether it is among the person's favorites."
  ),
};

export const getLabel = defineFunction({
  title: "Show a label",
  description: "Reads one personal label of a Todoist account by its id.",
  error: Failure,
  id: "todoist::labels::get",
  input: ById,
  output: Label,
  readOnly: true,
});

export const createLabel = defineFunction({
  title: "Create a label",
  description:
    "Makes a personal label in a Todoist account. A task takes it by name, in labels of todoist::tasks::update.",
  error: Failure,
  id: "todoist::labels::create",
  input: takesOnly(Schema.Struct({ ...looks, account, name: LabelName })),
  onBehalf: "nobody_else",
  output: Label,
});

export const updateLabel = defineFunction({
  title: "Change a label",
  description: `Renames one personal label of a Todoist account or changes its color or favorite; fields left out stay. ${HANDS_BACK}`,
  error: Failure,
  id: "todoist::labels::update",
  input: takesOnly(
    Schema.Struct({
      ...looks,
      account,
      id: Id,
      name: optional(LabelName, "The label's new name."),
    })
  ).check(changesSomething("name", "color", "is_favorite")),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Label.fields,
    before: replaced({
      color: Schema.optionalKey(Schema.String),
      is_favorite: Schema.optionalKey(Schema.Boolean),
      name: Schema.optionalKey(Schema.String),
    }),
  }),
});

export const deleteLabel = defineFunction({
  title: "Delete a label",
  approvalDescribe: describeId({ id: "todoist::labels::delete" }),
  description:
    "Deletes one personal label of a Todoist account for good and takes it off every open task, those in shared projects included; completed ones keep it, and reopening one makes the label again. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "todoist::labels::delete",
  input: takesOnly(
    Schema.Struct({ account, id: Id, name_now: nameNow("label") })
  ),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving a deletion reads; approval-gate calls it. It changes nothing. */
export const describeDeleteLabel = describeContract(deleteLabel);
