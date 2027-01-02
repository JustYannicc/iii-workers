/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the one failure of a pre-filled link, beside it. */
// The functions on a form itself: read it, make one, change it, publish it, link to it.
import { Schema } from "effect";
import { reads } from "google-suite";
import { change, lined } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";

import {
  ASKING,
  ASKS,
  CannotChange,
  ChangeFailure,
  formTitle,
  HANDS_BACK,
  NotCreated,
  ON_A_DRAFT,
  publishedNow,
  RunFailure,
  SendFailure,
  UNSEEN,
} from "../asks.ts";
import { publishLine } from "../form-lines.ts";
import { changeLine } from "../request-lines.ts";
import {
  Before,
  maskNames,
  NamedRequest,
  namesItsSections,
  Request,
  SectionsNow,
} from "./requests.ts";
import {
  account,
  Changed,
  Failure,
  Form,
  formId,
  NeedsAnotherRoute,
  Published,
} from "./shared.ts";

/** Who can open a published form and answer it, which Google keeps in Drive. */
export const MayAnswer = Schema.NullOr(
  Schema.Struct({
    anyone: Schema.Boolean.annotate({
      description: "Whether anyone with its link can: one is of type anyone.",
    }),
    domains: Schema.Array(Schema.String).annotate({
      description: "The domain of each that is of type domain, each once.",
    }),
    named: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "How many people and groups are of type user or group, each once.",
    }),
  })
).annotate({
  description:
    "Who can answer the form once it is published, from google-drive::permissions::list with published_view true: every permission whose view is published, and of the others, whose view is null, every one of type anyone or domain, and each user or group with the role reader or commenter. Google says that ordinary sharing lets people view and submit a form too. Its owner, writers and organizers are its editors and are not counted. null only when that cannot be read, such as when Drive is not turned on for the account. The person reads it when approving, and nothing changes when it is otherwise.",
});
export type MayAnswer = typeof MayAnswer.Type;

export const getForm = defineFunction({
  title: "Read a form",
  ...reads,
  description:
    "Reads one Google Form: its title, description, whether it is published and taking answers, where people answer it, and its questions, sections and other items, each with what is in it: choices, points and right answers too. Not what people answered.",
  error: Failure,
  id: "google-forms::forms::get",
  input: Schema.Struct({ account, id: formId }),
  output: Form,
});

const publishing = lined({
  id: ASKING.publish,
  input: Schema.Struct({
    accepting_responses: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Whether a published form takes answers; it does unless given false.",
      })
    ),
    account,
    id: formId,
    may_answer_now: MayAnswer,
    published: Schema.Boolean.annotate({
      description:
        "Whether the form is published afterwards: whoever it is shared with can then open it, and answer it unless it is closed. One that is not published they can no longer answer.",
    }),
    title_now: formTitle,
  }).check(
    Schema.makeFilter(({ accepting_responses, published }) =>
      accepting_responses === true && !published
        ? "a form that is not published takes no answers"
        : true
    )
  ),
  line: publishLine,
  tooMuch:
    "publish it while it is shared with fewer domains, after which they share it with the others in Google Forms, or let them do all of it there",
});
export const setPublishSettings = defineFunction({
  title: "Open or close a form",
  ...publishing.parts,
  description: `Publishes or unpublishes a Google Form, and opens or closes it for answers. Whoever it is shared with can then open and answer it, or can no longer answer it; on a closed one they are told that it takes no answers. When the form's results summary is on, which Google's API does not show, everybody who can answer sees everybody's answers. An unpublished form takes no answers. Legacy forms are refused. ${ASKS}`,
  error: SendFailure,
  onBehalf: "sends",
  output: Schema.Struct({ id: Schema.String, ...Published.fields }),
});
export const describePublish = publishing.describing(setPublishSettings);

export const createForm = change({
  title: "Create a form",
  description: `Creates a Google Form with a title and nothing else, in the account's Drive, that nobody else can open; add questions with google-forms::questions::create or google-forms::forms::batch-update. It is a draft: ${ASKING.publish} publishes it once the person approved that. Where an organisation opens new files to others, it is a private copy of an empty form, which goes to the bin. Without a form it fails with NotCreated, which names each one it made and what became of it. It needs the google-drive worker and Google Drive turned on for the account.`,
  error: Schema.Union([RunFailure, NotCreated]),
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
        description: `Only false, which it is unless given. true fails with AsksFirst, making nothing: ${ASKING.publish} publishes a form.`,
      })
    ),
    title: Schema.String.annotate({
      description: "The title people answering the form see.",
    }),
  }),
  output: Schema.Struct({
    ...Form.fields,
    empty_form_left: Schema.NullOr(Schema.String).annotate({
      description:
        "The id of an empty form this call made on the way and could not move to the bin; null when there is none.",
    }),
  }),
});

const Replies = {
  replies: Schema.Array(Schema.Record(Schema.String, Schema.Json)).annotate({
    description:
      "One per request, in order; a createItem reply holds the new itemId and questionId.",
  }),
  revision_id: Changed.fields.revision_id,
};
const BeforeEach = Schema.Array(Before).annotate({
  description:
    "What each request replaced, in order, in the shape the same kind of request takes: item or info or settings with its updateMask, or the index a moved item had; null for one that added something. A field updateMask names and that is not there had no value. To undo a batch, give them back from the last to the first, each item at the place it has then; through google-forms::forms::batch-update-any with a gone of its own, since what the change brought goes again. Through google-forms::forms::batch-update-any old words are without formatting or links, a question's answer rule is missing, and what this worker does not know in a question cannot be given back.",
});

export const batchUpdate = change({
  title: "Make several changes at once",
  description: `Changes a Google Form with Google's own batchUpdate requests: each one object named after its kind, such as {"createItem": {"item": {…}, "location": {"index": 0}}}, {"updateFormInfo": …}, {"updateSettings": …}, {"updateItem": …} or {"moveItem": …}. All are applied, or none. ${ON_A_DRAFT} So do an image, whose address Google fetches; turning a quiz off, also to undo turning it on; a question that would be of another kind, checkboxes instead of multiple choice or a long text instead of a short one included; moving a section that choices lead to; and whatever could not be put back. ${UNSEEN} deleteItem fails too, and ${ASKING.delete} deletes an item. ${HANDS_BACK}`,
  error: ChangeFailure,
  id: "google-forms::forms::batch-update",
  inputNames: maskNames,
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
    requests: Schema.Array(Request).check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({
    before: BeforeEach,
    form: Schema.NullOr(Form).annotate({
      description: "The form after the change, when include_form was true.",
    }),
    id: Schema.String,
    ...Replies,
  }),
});

const changing = lined({
  id: ASKING.change,
  input: Schema.Struct({
    account,
    id: formId,
    published_now: publishedNow,
    requests: Schema.Array(NamedRequest).check(Schema.isMinLength(1)),
    sections_now: Schema.optionalKey(SectionsNow),
    title_now: formTitle,
  }).check(namesItsSections),
  line: changeLine,
  tooMuch:
    "change less in one call, say it shorter, say in long_list what is new in a long list of choices, or let them do it in Google Forms",
});
export const batchUpdateAny = defineFunction({
  title: "Make several changes to an open form",
  ...changing.parts,
  inputNames: maskNames,
  description: `Changes a Google Form where the functions that run refuse: a published one, whose changes whoever answers it sees; an image, whose address Google fetches; turning a quiz off, which deletes all points, right answers and feedback for good, and takes grades given by hand off the form; a question of another kind, which may lose its points, right answers, feedback and answer rule; a section that choices lead to; a title or description that has text, which may lose its formatting and links; a short answer, paragraph or checkboxes question given anew, which may lose its answer rule. It takes Google's batchUpdate requests as google-forms::forms::batch-update does, and one that names an item says its id, kind and title too. Google replaces choices, a grading, a scale, a date or a video whole, so an update of one says in gone what it leaves out of it. ${ASKING.delete} deletes an item. All are applied, or none. ${ASKS} The person reads every field, so only as much as fits in one line goes in one call; one that does not fit is refused, and nothing changes. They may still be shown such a call; its line then says that it will be refused, and their yes changes nothing.`,
  error: Schema.Union([SendFailure, CannotChange]),
  onBehalf: "sends",
  output: Schema.Struct({ before: BeforeEach, id: Schema.String, ...Replies }),
});
export const describeBatchUpdateAny = changing.describing(batchUpdateAny);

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
  title: "Make a link with answers filled in",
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
