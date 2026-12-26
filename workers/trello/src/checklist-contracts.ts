// The checklists of a card: read, added and removed, and their items added, ticked, reworded and
// removed. What can be taken back runs (`onBehalf: "nobody_else"`); what Trello tells someone of,
// and what deletes, runs only on the person's approval of exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  refusedBy,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import {
  ChangeFailure,
  RunFailure,
  RunsOrAsks,
  SendFailure,
} from "./failures.ts";
import {
  account,
  ASKS,
  changesSomething,
  Done,
  due,
  Failure,
  nameNow,
  onCard,
  optional,
  position,
  HANDS_BACK,
  handsBack,
} from "./fields.ts";
import { checkItemLine, showsWhole } from "./lines.ts";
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
  description:
    "Adds an empty checklist to a Trello card; trello::check-items::create fills it.",
  error: RunFailure,
  id: "trello::checklists::create",
  input: takesOnly(
    Schema.Struct({
      account,
      card_id: onCard.card_id,
      name: text.annotate({ description: "The checklist's title." }),
      pos: position,
    })
  ),
  onBehalf: "nobody_else",
  output: Checklist,
});

export const deleteChecklist = defineFunction({
  approvalDescribe: describeId({ id: "trello::checklists::delete" }),
  description:
    "Deletes a checklist of a Trello card for good, with its items, for everyone on the board. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "trello::checklists::delete",
  input: takesOnly(
    Schema.Struct({ ...onCard, id: Id, name_now: nameNow("checklist") })
  ),
  onBehalf: "sends",
  output: Done,
});

const TELLING = "trello::check-items::update-telling";

/** Refused where it does not belong, so that nobody takes it for done. */
const username = optional(
  Schema.NullOr(Id),
  `Not taken here: ${TELLING} assigns an item.`
);

export const createCheckItem = defineFunction({
  description: `Adds an item to a checklist of a Trello card, assigned to nobody. One that mentions someone (@name), whom Trello tells, or a username fails with AsksFirst, adding nothing: add it without, then ${TELLING} does that.`,
  error: RunsOrAsks,
  id: "trello::check-items::create",
  input: takesOnly(
    Schema.Struct({
      account,
      checked: optional(Schema.Boolean, "Whether it starts ticked."),
      checklist_id: Id,
      due,
      name: text.annotate({ description: "What the item says." }),
      pos: position,
      username,
    })
  ),
  onBehalf: "nobody_else",
  output: CheckItem,
});

export const updateCheckItem = defineFunction({
  description: `Ticks an item of a Trello card's checklist, unticks it, or changes what it says, its date or its place. Trello tells whoever has the item of a new date. ${HANDS_BACK} Assigning it, and words that mention someone (@name), fail with AsksFirst, changing nothing: ${TELLING} does those.`,
  error: RunsOrAsks,
  id: "trello::check-items::update",
  input: takesOnly(
    Schema.Struct({
      account,
      card_id: onCard.card_id,
      checked: optional(Schema.Boolean, "true ticks it, false unticks it."),
      due,
      id: onItem.id,
      name: optional(text, "What the item says from now on."),
      pos: position,
      username,
    })
  ).check(changesSomething("checked", "due", "name", "pos", "username")),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...CheckItem.fields,
    ...handsBack({
      due: Schema.optionalKey(Schema.NullOr(Schema.String)),
      name: Schema.optionalKey(Schema.String),
    }),
  }),
});

/** What it takes, whether or not its line can show everyone it names. */
const TellingInput = takesOnly(
  Schema.Struct({
    ...onItem,
    due,
    name: optional(text, "What the item says from now on."),
    username: optional(
      Schema.NullOr(Id),
      "Who it is assigned to, by the username trello::board-members::list gives; null for nobody. Give username_now with it."
    ),
    username_now: optional(
      Schema.NullOr(Id),
      "Who has it now, by username, null for nobody: idMember of trello::checklists::list says who. The person reads who it is taken from when approving, and nothing changes when it is someone else's."
    ),
  })
).check(
  changesSomething("due", "name", "username"),
  Schema.makeFilter((input) =>
    (input.username === undefined) === (input.username_now === undefined)
      ? true
      : "give username and username_now together"
  )
);

export const updateCheckItemTelling = defineFunction({
  approvalDescribe: describeId({ id: TELLING }),
  description: `Assigns an item of a Trello card's checklist to someone on the board, or to nobody, or changes its words to some that mention someone (@name): Trello tells them, and may tell whoever it is taken from. A date can be given with it. Trello offers people and dates on items only on boards of a paid Workspace. ${ASKS}`,
  error: ChangeFailure,
  id: TELLING,
  input: TellingInput.check(showsWhole(checkItemLine)),
  onBehalf: "sends",
  output: Schema.Struct({
    ...CheckItem.fields,
    ...handsBack({
      due: Schema.optionalKey(Schema.NullOr(Schema.String)),
      name: Schema.optionalKey(Schema.String),
    }),
  }),
});

export const deleteCheckItem = defineFunction({
  approvalDescribe: describeId({ id: "trello::check-items::delete" }),
  description:
    "Deletes an item of a Trello card's checklist for good, for everyone on the board. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "trello::check-items::delete",
  input: takesOnly(Schema.Struct(onItem)),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeDeleteChecklist = describeContract(deleteChecklist);
export const describeUpdateCheckItemTelling = describeContract(
  { ...updateCheckItemTelling, input: TellingInput },
  refusedBy(updateCheckItemTelling)
);
export const describeDeleteCheckItem = describeContract(deleteCheckItem);
