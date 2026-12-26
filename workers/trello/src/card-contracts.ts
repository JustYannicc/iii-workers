// A card copied, taken to another board, given members or deleted, on the person's approval of
// exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  refusedBy,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { ChangeFailure, SendFailure } from "./failures.ts";
import {
  ASKS,
  Done,
  nameNow,
  onCard,
  optional,
  position,
  seenBy,
} from "./fields.ts";
import { setMembersLine, showsWhole } from "./lines.ts";
import { Card } from "./shapes.ts";

/** The list a card goes to, by the names the person reads, and who sees its board. */
const toList = {
  ...seenBy,
  to_board_name: nameNow("list's board"),
  to_list_id: Id.annotate({ description: "The list it goes to." }),
  to_list_name: nameNow("list"),
};

export const copyCard = defineFunction({
  approvalDescribe: describeId({ id: "trello::cards::copy" }),
  description: `Copies a Trello card into a list, on the same board or another, with everything on it, comments and attachments included, unless keep says what to take. Trello tells whoever watches that list or board, and the members it puts on the copy. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::cards::copy",
  input: takesOnly(
    Schema.Struct({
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
      ...toList,
    })
  ),
  onBehalf: "sends",
  output: Card,
});

export const moveCard = defineFunction({
  approvalDescribe: describeId({ id: "trello::cards::move" }),
  description: `Moves a Trello card, with its text, checklists, attachments and comments, to a list of another board, whose members then see it. Its history stays behind, and members who are not on that board come off it. Trello tells whoever watches it. ${ASKS} Within its board, trello::cards::update moves it without asking.`,
  error: ChangeFailure,
  id: "trello::cards::move",
  input: takesOnly(Schema.Struct({ ...onCard, ...toList, pos: position })),
  onBehalf: "sends",
  output: Card,
});

/** What it takes, whether or not its line can show everyone it names. */
const MembersInput = takesOnly(
  Schema.Struct({
    ...onCard,
    taken_off: Schema.Array(Id).annotate({
      description:
        "Everyone who is on the card now and not among usernames, by username; empty for nobody. idMembers of trello::cards::get says who is on it, and trello::board-members::list what they are called. The person reads them when approving, and nothing changes when they are others.",
    }),
    usernames: Schema.Array(Id).annotate({
      description:
        "Everyone who is on the card from then on, by the username trello::board-members::list gives, never an id; empty for nobody.",
    }),
  })
);

export const setCardMembers = defineFunction({
  approvalDescribe: describeId({ id: "trello::cards::set-members" }),
  description: `Puts exactly these members of the board on a Trello card and takes off whoever else is on it. Trello tells whoever is new on it, who then watches the card, and may tell whoever comes off. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::cards::set-members",
  input: MembersInput.check(showsWhole(setMembersLine)),
  onBehalf: "sends",
  output: Card,
});

export const deleteCard = defineFunction({
  approvalDescribe: describeId({ id: "trello::cards::delete" }),
  description:
    "Deletes a Trello card for good, with its comments, checklists and attachments, for everyone on the board. It runs only after the person approves exactly this call. To put a card away, archive it with trello::cards::update.",
  error: SendFailure,
  id: "trello::cards::delete",
  input: takesOnly(Schema.Struct(onCard)),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCopyCard = describeContract(copyCard);
export const describeMoveCard = describeContract(moveCard);
export const describeSetCardMembers = describeContract(
  { ...setCardMembers, input: MembersInput },
  refusedBy(setCardMembers)
);
export const describeDeleteCard = describeContract(deleteCard);
