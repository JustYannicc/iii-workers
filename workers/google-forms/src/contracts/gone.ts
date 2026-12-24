/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What goes when an update takes the place of a part of an item. Google keeps nothing of that part
// that the update leaves out, so where the person is asked, the call names it beside the update.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#updateitemrequest
import { Schema } from "effect";

import { readNow } from "../asks.ts";

/** What can go besides what has words of its own, by the field it is in. */
export const PARTS = [
  "automatic_scoring",
  "choice_leads",
  "feedback",
  "feedback_when_right",
  "feedback_when_wrong",
  "high_label",
  "link_name",
  "low_label",
  "other_choice",
  "other_choice_lead",
  "shuffle",
  "something_else",
  "time",
  "video_alignment",
  "video_width",
  "year",
] as const;
export type GonePart = (typeof PARTS)[number];

const Each = Schema.optionalKey(Schema.Array(Schema.String));

export const Gone = Schema.Struct({
  choices: Each.annotate({
    description: "The value of each choice that is left out.",
  }),
  leads: Each.annotate({
    description:
      "The value of each choice that stays, has a goToAction or goToSectionId now and gets neither.",
  }),
  links: Each.annotate({
    description:
      "The address of each link or video in feedback that the same feedback no longer has, or that goes with it.",
  }),
  parts: Schema.optionalKey(Schema.Array(Schema.Literals(PARTS))).annotate({
    description:
      "Whatever else goes: automatic_scoring when the grading given has no right answer any more, or the grading is taken off, and, when only the choices change, when every right answer that is a choice now is none afterwards; choice_leads when a question whose choices lead somewhere is no longer one of choices; feedback is generalFeedback, and a feedback goes when it has neither text nor material any more; link_name the displayText of a link that stays; other_choice the choice with isOther, and other_choice_lead where it leads when it stays; shuffle, time (includeTime) and year (includeYear) when they are true now and not given; something_else what the item has there and updateItem has no field for.",
  }),
  right_answers: Each.annotate({
    description:
      "Each of correctAnswers that is left out; and, when the update gives choices and no grading, each that is one of the choices now and none of them afterwards, such as one that is reworded.",
  }),
}).annotate({
  description: readNow(
    "Exactly what goes when this update takes the place of what the item has now, as content in google-forms::forms::get shows it; {} when nothing goes. It goes with an update whose mask names choiceQuestion, dateQuestion, grading, scaleQuestion or videoItem.video, which Google replaces whole, and with one that makes another kind of question of one with choices, and with no other; a grading that is taken off goes whole. What the update gives another value is not named, nor what goes because the question becomes one of another field, such as a text instead of choices, but where those choices lead. A label or a feedback that is given empty goes."
  ),
});
export type Gone = typeof Gone.Type;

const Place = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
/** What a call says of a list of choices that the person could not read whole. */
export const LongList = Schema.Struct({
  new: Schema.Array(Place).check(Schema.isUnique()).annotate({
    description:
      "The places in options, counted from 0, of each choice that is not there now, that leads to another place than now, or that gets an image; empty when none does. One that no longer leads anywhere is in gone.leads instead.",
  }),
  reordered: Schema.Boolean.annotate({
    description:
      "Whether the others, which stay, are in another order among themselves than now.",
  }),
}).annotate({
  description: readNow(
    "Only for choices of a question that has choices now, when their list is too long for the person to read whole. Where it fits after all, they read all of it, and the call is held to this just the same. Else they read each choice that is new and its place, what goes, how many stay, and whether those keep their order."
  ),
});
export type LongList = typeof LongList.Type;
