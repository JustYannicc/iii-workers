// A card copied or deleted, on the person's approval of exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ChangeFailure, SendFailure } from "./failures.ts";
import { ASKS, Done, nameNow, onCard, optional, position } from "./fields.ts";
import { Card } from "./shapes.ts";

export const copyCard = defineFunction({
  approvalDescribe: describeId({ id: "trello::cards::copy" }),
  description: `Copies a Trello card into a list, on the same board or another, with everything on it, comments and attachments included, unless keep says what to take. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::cards::copy",
  input: Schema.Struct({
    ...onCard,
    keep: optional(
      Schema.Array(
        Schema.Literals([
          "attachments",
          "checklists",
          "comments",
          "customFields",
          "due",
          "labels",
          "members",
          "start",
          "stickers",
        ])
      ).check(Schema.isMinLength(1)),
      "What to take over beside the title and description; everything unless given."
    ),
    name: optional(Schema.NonEmptyString, "The copy's title, if another."),
    pos: position,
    to_another_board: Schema.Boolean.annotate({
      description:
        "Whether the list is on another board than the card, whose members then see the copy. The person reads it when approving, and nothing is copied when it is otherwise.",
    }),
    to_board_name: nameNow("list's board"),
    to_public_board: Schema.Boolean.annotate({
      description:
        "Whether the list's board is public (prefs.permissionLevel of trello::boards::list), so that anyone on the internet sees the copy. The person reads it when approving, and nothing is copied when it is otherwise.",
    }),
    to_list_id: Id.annotate({ description: "The list the copy goes in." }),
    to_list_name: nameNow("list"),
  }),
  onBehalf: "sends",
  output: Card,
});

export const deleteCard = defineFunction({
  approvalDescribe: describeId({ id: "trello::cards::delete" }),
  description:
    "Deletes a Trello card for good, with its comments, checklists and attachments, for everyone on the board. It runs only after the person approves exactly this call. To put a card away, archive it with trello::cards::update.",
  error: SendFailure,
  id: "trello::cards::delete",
  input: Schema.Struct(onCard),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCopyCard = describeContract(copyCard);
export const describeDeleteCard = describeContract(deleteCard);
