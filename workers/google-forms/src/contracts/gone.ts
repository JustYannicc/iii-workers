/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What goes when an update takes the place of a part of an item. Google keeps nothing of that part
// that the update leaves out, so where the person is asked, the call names it beside the update.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#updateitemrequest
import { Schema } from "effect";

import { readNow } from "../asks.ts";

/** What can go besides what has words of its own, by the field it is in. */
export const PARTS = [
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
      "Whatever else goes: feedback is generalFeedback; link_name the displayText of a link that stays; other_choice the choice with isOther, and other_choice_lead where it leads when it stays; shuffle, time (includeTime) and year (includeYear) when they are true now and not given; something_else what the item has there and updateItem has no field for.",
  }),
  right_answers: Each.annotate({
    description: "Each of correctAnswers that is left out.",
  }),
}).annotate({
  description: readNow(
    "Exactly what goes when this update takes the place of what the item has now, as content in google-forms::forms::get shows it; {} when nothing goes. It goes with an update whose mask names choiceQuestion, dateQuestion, grading, scaleQuestion or videoItem.video, which Google replaces whole, and with no other; a grading that is taken off goes whole. What the update gives another value is not named, nor what goes because the question becomes one of another field, such as a text instead of choices."
  ),
});
export type Gone = typeof Gone.Type;
