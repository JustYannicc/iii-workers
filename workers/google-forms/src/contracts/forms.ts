/* oxlint-disable max-classes-per-file -- the one failure of a pre-filled link, beside it. */
// The functions on a form itself: read it, make one, change it, publish it, link to it.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  Form,
  formId,
  NeedsAnotherRoute,
  Published,
} from "./shared.ts";

export const getForm = defineFunction({
  ...reads,
  description:
    "Reads one Google Form: its title, description, whether it is published and taking answers, where people answer it, and its questions and sections by title. Not its answers.",
  error: Failure,
  id: "google-forms::forms::get",
  input: Schema.Struct({ account, id: formId }),
  output: Form,
});

export const setPublishSettings = defineFunction({
  ...writes,
  description:
    "Publishes or unpublishes a Google Form, and opens or closes it for answers. An unpublished form takes no answers. Legacy forms are refused.",
  error: Failure,
  id: "google-forms::forms::set-publish-settings",
  input: Schema.Struct({
    accepting_responses: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Whether the form takes answers; the same as published unless given. Ignored when published is false.",
      })
    ),
    account,
    id: formId,
    published: Schema.Boolean.annotate({
      description: "Whether the form is published and visible to others.",
    }),
  }),
  output: Schema.Struct({ id: Schema.String, ...Published.fields }),
});

export const createForm = defineFunction({
  ...writes,
  description:
    "Creates a Google Form with a title and nothing else, in the account's Drive; add questions with google-forms::forms::batch-update. Published and taking answers unless published is false.",
  error: Failure,
  id: "google-forms::forms::create",
  input: Schema.Struct({
    account,
    document_title: Schema.optionalKey(
      Schema.String.annotate({
        description: "The name in Drive; the title unless given.",
      })
    ),
    published: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "false makes a draft that takes no answers; true unless given.",
      })
    ),
    title: Schema.String.annotate({
      description: "The title people answering the form see.",
    }),
  }),
  output: Form,
});

export const batchUpdate = defineFunction({
  ...writes,
  description:
    'Changes a Google Form with Google\'s own batchUpdate requests: each one object named after its kind, such as {"createItem": {"item": {…}, "location": {"index": 0}}}, {"updateFormInfo": …}, {"updateSettings": …}, {"updateItem": …}, {"moveItem": …} or {"deleteItem": …}. All are applied, or none.',
  error: Failure,
  id: "google-forms::forms::batch-update",
  input: Schema.Struct({
    account,
    id: formId,
    include_form: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Answer the form as it is after the change; false unless given.",
      })
    ),
    required_revision_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Change only if the form is still at this revision (revision_id from google-forms::forms::get); Google refuses it otherwise.",
      })
    ),
    requests: Schema.Array(Schema.Record(Schema.String, Schema.Json)).check(
      Schema.isMinLength(1)
    ),
  }),
  output: Schema.Struct({
    form: Schema.NullOr(Form).annotate({
      description: "The form after the change, when include_form was true.",
    }),
    id: Schema.String,
    replies: Schema.Array(Schema.Record(Schema.String, Schema.Json)).annotate({
      description:
        "One per request, in order; a createItem reply holds the new itemId and questionId.",
    }),
    revision_id: Schema.NullOr(Schema.String).annotate({
      description: "The form's revision after the change.",
    }),
  }),
});

/** A pre-filled link named a question the form does not have. */
export class QuestionNotFound extends Schema.TaggedError<QuestionNotFound>()(
  "QuestionNotFound",
  { form_id: Schema.String, question_id: Schema.String }
) {
  override get message() {
    return `The form ${this.form_id} has no question ${this.question_id}.`;
  }
}

export const prefilledLink = defineFunction({
  ...reads,
  description:
    "Makes a link that opens a Google Form with some answers already filled in, as the form editor's Get pre-filled link does. Answers are by question id (an item's question_ids in google-forms::forms::get); a checkbox question takes several values.",
  error: Schema.Union([Failure, QuestionNotFound, NeedsAnotherRoute]),
  id: "google-forms::forms::prefilled-link",
  input: Schema.Struct({
    account,
    answers: Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Array(Schema.String)])
    ),
    id: formId,
  }),
  output: Schema.Struct({ link: Schema.String }),
});
