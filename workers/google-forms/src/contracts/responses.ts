/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The answers people sent to a form.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, formId } from "./shared.ts";

/** One question's answer: its text values, files and grade. */
export const Answer = Schema.Struct({
  correct: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "For a graded quiz: whether it was right. A score of 0 alone does not mean wrong.",
  }),
  files: Schema.Array(
    Schema.Struct({
      file_id: Schema.String.annotate({ description: "The file in Drive." }),
      file_name: Schema.String,
      mime_type: Schema.String,
    })
  ),
  question_id: Schema.String.annotate({
    description:
      "The question it answers: one of an item's question_ids in google-forms::forms::get.",
  }),
  score: Schema.NullOr(Schema.Finite),
  text: Schema.Array(Schema.String).annotate({
    description:
      "The values given: one for a choice, several for checkboxes, a number for a scale; a date as MM-DD, YYYY-MM-DD, MM-DD HH:MM or YYYY-MM-DD HH:MM; a time or a duration as HH:MM.",
  }),
});

/** One person's answers to a form. */
export const FormResponse = Schema.Struct({
  answers: Schema.Array(Answer),
  created_at: Schema.String,
  id: Schema.String,
  respondent_email: Schema.NullOr(Schema.String).annotate({
    description: "When the form collects addresses.",
  }),
  submitted_at: Schema.String.annotate({
    description: "When it was last submitted, as an ISO time.",
  }),
  total_score: Schema.NullOr(Schema.Finite).annotate({
    description: "For a graded quiz.",
  }),
});
export type FormResponse = typeof FormResponse.Type;

export const listResponses = defineFunction({
  title: "List a form's answers",
  ...reads,
  description:
    "Lists the answers people sent to a Google Form, with every question's answer, in no order Google promises. submitted_after returns only those submitted later: to check for new ones, pass the latest submitted_at seen.",
  error: Failure,
  id: "google-forms::responses::list",
  input: Schema.Struct({
    account,
    form_id: formId,
    limit: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 5000, minimum: 1 })
      ).annotate({
        description: "Most to return in one page; Google's 5,000 unless given.",
      })
    ),
    page_token: Schema.optionalKey(Schema.String),
    submitted_after: Schema.optionalKey(
      Schema.String.check(
        Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u)
      ).annotate({
        description:
          "Only answers submitted after this time, in UTC, such as 2026-12-01T09:00:00Z.",
      })
    ),
  }),
  output: Schema.Struct({
    next_page_token: Schema.NullOr(Schema.String).annotate({
      description:
        "Pass as page_token, with the same form and submitted_after, for the next page; null on the last.",
    }),
    responses: Schema.Array(FormResponse),
  }),
});

export const getResponse = defineFunction({
  title: "Read one person's answers",
  ...reads,
  description:
    "Reads one person's answers to a Google Form by the response's id.",
  error: Failure,
  id: "google-forms::responses::get",
  input: Schema.Struct({ account, form_id: formId, id: Id }),
  output: FormResponse,
});
