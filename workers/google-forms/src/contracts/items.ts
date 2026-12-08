// Typed changes to a form: its title and description, its settings, and its questions and other
// items. Each is one forms.batchUpdate; google-forms::forms::batch-update takes Google's own
// requests for anything else.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { account, Changed, Failure, formId, ItemNotFound } from "./shared.ts";

const itemId = Id.annotate({
  description: "The item's id, from google-forms::forms::get.",
});

const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const updateForm = defineFunction({
  ...writes,
  description:
    "Changes the title or the description people see on a Google Form. The name in Drive stays.",
  error: Failure,
  id: "google-forms::forms::update",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    id: formId,
    title: Schema.optionalKey(Schema.String),
  }).check(
    Schema.makeFilter((input) =>
      input.title === undefined && input.description === undefined
        ? "give title, description or both"
        : true
    )
  ),
  output: Changed,
});

export const setSettings = defineFunction({
  ...writes,
  description:
    "Makes a Google Form a quiz or not, and sets whether it collects responders' addresses. Turning a quiz off deletes every question's grading.",
  error: Failure,
  id: "google-forms::forms::set-settings",
  input: Schema.Struct({
    account,
    email_collection: Schema.optionalKey(
      Schema.Literals(["none", "verified", "responder_input"]).annotate({
        description:
          "none; verified: the signed-in responder's own address; responder_input: a field they fill in.",
      })
    ),
    id: formId,
    is_quiz: Schema.optionalKey(Schema.Boolean),
  }).check(
    Schema.makeFilter((input) =>
      input.is_quiz === undefined && input.email_collection === undefined
        ? "give is_quiz, email_collection or both"
        : true
    )
  ),
  output: Changed,
});

export const QuestionType = Schema.Literals([
  "short_answer",
  "paragraph",
  "multiple_choice",
  "checkboxes",
  "dropdown",
  "linear_scale",
  "rating",
  "date",
  "time",
]);

export const createQuestion = defineFunction({
  ...writes,
  description:
    "Adds a question to a Google Form: short answer, paragraph, multiple choice, checkboxes, dropdown, linear scale, rating, date or time, at the end unless index says where. File upload questions cannot be added through Google's API (google-forms::questions::create-file-upload says so); grids and branching go through google-forms::forms::batch-update.",
  error: Failure,
  id: "google-forms::questions::create",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    id: formId,
    index: Schema.optionalKey(
      Index.annotate({ description: "Where it goes among the items, from 0." })
    ),
    options: Schema.optionalKey(
      Schema.Array(Schema.String.check(Schema.isMinLength(1)))
        .check(
          Schema.isMinLength(1),
          Schema.makeFilter((options: readonly string[]) =>
            new Set(options).size === options.length ? true : "each option once"
          )
        )
        .annotate({
          description:
            "The choices, for multiple_choice, checkboxes and dropdown: each once, none empty.",
        })
    ),
    rating: Schema.optionalKey(
      Schema.Struct({
        icon: Schema.optionalKey(
          Schema.Literals(["star", "heart", "thumb_up"])
        ),
        levels: Schema.optionalKey(
          Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 3 }))
        ),
      }).annotate({
        description:
          "For rating: 3 to 10 icons (5 unless given), star unless given.",
      })
    ),
    required: Schema.optionalKey(Schema.Boolean),
    scale: Schema.optionalKey(
      Schema.Struct({
        high: Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 2 })),
        high_label: Schema.optionalKey(Schema.String),
        low: Schema.Int.check(Schema.isBetween({ maximum: 1, minimum: 0 })),
        low_label: Schema.optionalKey(Schema.String),
      }).annotate({ description: "For linear_scale: from 0 or 1 to 2..10." })
    ),
    title: Schema.String.annotate({ description: "The question people see." }),
    type: QuestionType,
  }).check(
    Schema.makeFilter((input) => {
      const choice = ["multiple_choice", "checkboxes", "dropdown"].includes(
        input.type
      );
      if (choice !== (input.options !== undefined)) {
        return "options go with multiple_choice, checkboxes and dropdown, and only with them";
      }
      if ((input.type === "linear_scale") !== (input.scale !== undefined)) {
        return "scale goes with linear_scale, and only with it";
      }
      return input.rating === undefined || input.type === "rating"
        ? true
        : "rating goes only with the rating type";
    })
  ),
  output: Schema.Struct({
    ...Changed.fields,
    item_id: Schema.String,
    question_id: Schema.NullOr(Schema.String).annotate({
      description: "The id answers will name this question by.",
    }),
  }),
});

export const moveItem = defineFunction({
  ...writes,
  description:
    "Moves a question or other item of a Google Form so that it ends up at index, counted from 0 in the list as it is after the move: 0 makes it first, the number of items less one makes it last.",
  error: Schema.Union([Failure, ItemNotFound]),
  id: "google-forms::items::move",
  input: Schema.Struct({ account, id: formId, index: Index, item_id: itemId }),
  output: Changed,
});

export const deleteItem = defineFunction({
  ...writes,
  description:
    "Deletes a question or other item of a Google Form. Answers already given to it stay in the responses.",
  error: Schema.Union([Failure, ItemNotFound]),
  id: "google-forms::items::delete",
  input: Schema.Struct({ account, id: formId, item_id: itemId }),
  output: Changed,
});
