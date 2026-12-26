// The labels of a board: read, made, changed (`onBehalf: "nobody_else"`: it can be taken back) and
// deleted, which takes one off every card for good and runs only on the person's approval of
// exactly that call (`onBehalf: "sends"`). A label may have no name, so its color goes with it.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { RunFailure, SendFailure } from "./failures.ts";
import {
  account,
  changesSomething,
  Done,
  Failure,
  HANDS_BACK,
  handsBack,
  onBoard,
  optional,
} from "./fields.ts";
import { Label, LabelColor } from "./shapes.ts";

const Color = Schema.NullOr(LabelColor);

const onLabel = {
  account,
  board_name: onBoard.board_name,
  color_now: Schema.NullOr(Schema.String).annotate({
    description:
      "The label's color as it is now, null for none. The person reads it when approving.",
  }),
  id: Id,
  name_now: Schema.String.annotate({
    description:
      "The label's name as it is now, empty when it has none. The person reads it when approving, and nothing changes when the id names another.",
  }),
};

export const listLabels = defineFunction({
  description:
    "Lists the labels of a Trello board, up to 1000: the ids trello::cards::create and trello::cards::update take in label_ids.",
  error: Failure,
  id: "trello::labels::list",
  input: Schema.Struct({ account, board_id: onBoard.board_id }),
  output: Schema.Struct({ labels: Schema.Array(Label) }),
  readOnly: true,
});

export const createLabel = defineFunction({
  description: "Makes a label on a Trello board.",
  error: RunFailure,
  id: "trello::labels::create",
  input: takesOnly(
    Schema.Struct({
      account,
      board_id: onBoard.board_id,
      color: Color.annotate({
        description: "Its color; null keeps it off the front of cards.",
      }),
      name: Schema.String.annotate({ description: "Its name; may be empty." }),
    })
  ),
  onBehalf: "nobody_else",
  output: Label,
});

export const updateLabel = defineFunction({
  description: `Renames a label of a Trello board or changes its color, on every card that has it. ${HANDS_BACK}`,
  error: RunFailure,
  id: "trello::labels::update",
  input: takesOnly(
    Schema.Struct({
      account,
      color: optional(Color, "Its new color; null keeps it off the front."),
      id: Id,
      name: optional(Schema.String, "Its new name; empty for none."),
    })
  ).check(changesSomething("color", "name")),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Label.fields,
    ...handsBack({
      color: Schema.optionalKey(Schema.NullOr(Schema.String)),
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  }),
});

export const deleteLabel = defineFunction({
  approvalDescribe: describeId({ id: "trello::labels::delete" }),
  description:
    "Deletes a label of a Trello board for good and takes it off every card. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "trello::labels::delete",
  input: takesOnly(Schema.Struct(onLabel)),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving a deletion reads; approval-gate calls it. It changes nothing. */
export const describeDeleteLabel = describeContract(deleteLabel);
