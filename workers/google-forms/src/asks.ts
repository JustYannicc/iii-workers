/* oxlint-disable max-classes-per-file -- how a change refuses, a few lines each. */
// How a change that runs refuses what belongs to one that asks, and how one that asks holds a call
// to what the person read. No failure says a title, a name, an address or a question: a failure
// ends up in traces, and the caller has them.
import { Effect, Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { service } from "./service.ts";
import { isWhole } from "./words.ts";
import type { Line } from "./words.ts";

/** The functions that ask, as those that run name them. */
export const ASKING = {
  change: "google-forms::forms::batch-update-any",
  copy: "google-drive::files::copy-any",
  delete: "google-forms::items::delete",
  publish: "google-forms::forms::set-publish-settings",
  trash: "google-forms::forms::trash-any",
} as const;

const WHY = {
  answer_rule:
    "the question may have a rule its answers must meet, which Google's API does not show and which could not be put back",
  deletes_item: "a deleted item cannot be brought back",
  image_address:
    "Google fetches an image from the address given, so whoever runs that address is told",
  legacy:
    "the form is from before Google added publishing, and its copy could take answers with no way here to stop it",
  leads_there:
    "choices lead to this section, and Google does not say whether they still would",
  no_way_back: "Google has something there that this worker could not put back",
  not_own:
    "the form is not the account's own, such as one in a shared drive, and others would lose it or get it back",
  published:
    "the form is published, or Google does not say that it is not, so people who answer it are concerned",
  other_question:
    "the question would be of another kind: its points, right answers, feedback and the rule its answers must meet may be lost, and answers already given may no longer fit",
  publishes: "a published form can be opened and answered by others",
  text_format:
    "the text that is there may have formatting and links, which Google's API does not show and which could not be put back",
  quiz_off:
    "turning a quiz off deletes the points, right answers and feedback of every question for good",
  shared: "others have the form too, and after 30 days in the bin it is gone",
  untitled:
    "the form is published and has no title, so people who answer it may see its name in Drive",
} as const;

/** What a change that runs leaves to one that asks: refused before anything is changed. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  reason: Schema.Literals([
    "answer_rule",
    "deletes_item",
    "image_address",
    "leads_there",
    "legacy",
    "no_way_back",
    "not_own",
    "other_question",
    "published",
    "publishes",
    "quiz_off",
    "shared",
    "text_format",
    "untitled",
  ]),
}) {
  override get message() {
    const does =
      this.reason === "untitled"
        ? "gives it a title, after which it can be renamed"
        : "does it";
    return `Nothing was changed: ${WHY[this.reason]}. ${this.function_id} ${does}, once the person approved exactly that call.`;
  }
}

/** Fails with AsksFirst when `asks`. */
export const leftTo = (
  function_id: string,
  reason: AsksFirst["reason"],
  asks: boolean
) => (asks ? Effect.fail(new AsksFirst({ function_id, reason })) : Effect.void);

const NOT_SO = {
  other_item:
    "the form has another item there than this call says, or another section by that id",
  other_loss:
    "a change would take away, or bring, something else than this call says, going by content in google-forms::forms::get",
  other_name: "the form has another name in Drive than this call says",
  other_responders:
    "others can answer the form than may_answer_now says, or Google does not say who can",
  other_title: "the form has another title than this call says",
  published_or_not:
    "the form is published, or not, otherwise than this call says",
} as const;

/** An approved call names something other than what the person read. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals([
      "other_item",
      "other_loss",
      "other_name",
      "other_responders",
      "other_title",
      "published_or_not",
    ]),
    request: Schema.optionalKey(
      Schema.Int.annotate({
        description: "With other_loss, which of the requests, from 0.",
      })
    ),
    said_otherwise: Schema.optionalKey(
      Schema.Array(
        Schema.Literals([
          "choices",
          "leads",
          "links",
          "long_list",
          "parts",
          "right_answers",
        ])
      ).annotate({
        description:
          "With other_loss, what the request says otherwise: long_list, or the lists of gone.",
      })
    ),
  }
) {
  override get message() {
    const where =
      this.request === undefined
        ? ""
        : ` (request ${this.request}: ${this.said_otherwise?.join(", ") ?? ""})`;
    return `Nothing was changed: ${NOT_SO[this.reason]}${where}. Read it again and ask with what it says now.`;
  }
}

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (reason: NotWhatWasApproved["reason"], holds: boolean) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ reason }));

/** The call names a field the function does not take. Nothing was changed. */
export class FieldNotTaken extends Schema.TaggedError<FieldNotTaken>()(
  "FieldNotTaken",
  { fields: Schema.Array(Schema.String), function_id: Schema.String }
) {
  override get message() {
    return `Nothing was changed: ${this.function_id} does not take ${this.fields.join(", ")}. Leave it out, or use the function that takes it.`;
  }
}

const CANNOT = {
  file_upload:
    "the item takes files, and Google's API could not make such a question again",
  no_item: "the form has no item at that index",
  option_images:
    "a choice has an image, which would be lost and could not be put back",
  other_kind:
    "the item has nothing of what would change: it is no question, or no video",
} as const;

/** A request of a batch that no approval would make right. Nothing of the batch was applied. */
export class CannotChange extends Schema.TaggedError<CannotChange>()(
  "CannotChange",
  {
    reason: Schema.Literals([
      "file_upload",
      "no_item",
      "option_images",
      "other_kind",
    ]),
    request: Schema.Int.annotate({
      description: "Which of the requests, from 0.",
    }),
  }
) {
  override get message() {
    return `Nothing was changed: request ${this.request} cannot be done, since ${CANNOT[this.reason]}.`;
  }
}

/** The form was copied, and it could not be made sure that the copy takes no answers. */
export class CopyMayBePublished extends Schema.TaggedError<CopyMayBePublished>()(
  "CopyMayBePublished",
  { id: Schema.String.annotate({ description: "The copy." }) }
) {
  override get message() {
    return `The form was copied and the copy exists now, with the id ${this.id}, but it may be published and take answers: Google did not say, or did not unpublish it. Nobody was given its link. Do not copy it again: read it with google-forms::forms::get, and close it with ${ASKING.publish}.`;
  }
}

/** What became of a form that a call made and did not keep. */
const Became = Schema.Struct({
  id: Schema.String,
  in_bin: Schema.Boolean.annotate({
    description:
      "Whether Google Drive said that it is in the bin; else it may still be where it was made.",
  }),
  title: Schema.Literals(["never_in", "still_in", "taken_out"]).annotate({
    description:
      "never_in: it is empty. taken_out: it had its title or name for a moment, and was read to be empty since. still_in: it may still have them, also in the bin, where whoever could open it still can.",
  }),
});
export type FormMade = typeof Became.Type;

const WHY_NONE = {
  drive_silent:
    "Google Drive did not say who could open the new form. Nothing is wrong with the form asked for: try again",
  not_closed:
    "Google did not say that the new form is closed to answers. Try again",
  others_can_open:
    "others could open the new form, or Google Drive names nobody who can. No function here makes one then: a person makes it in Google Forms",
  stopped: "it stopped on the way",
} as const;

const BECAME = {
  never_in: "is empty",
  still_in: "may still have the title or the name asked for",
  taken_out: "had the title for a moment and is empty again",
} as const;

/** No form came of the call. Whatever it made is named, with what became of it. */
export class NotCreated extends Schema.TaggedError<NotCreated>()("NotCreated", {
  because: Schema.optionalKey(Schema.String).annotate({
    description: "What Google, Google Drive or connect said, in our words.",
  }),
  forms: Schema.Array(Became).annotate({
    description: "Each form the call made; empty when it made none.",
  }),
  maybe_another: Schema.Boolean.annotate({
    description:
      'Whether Google may have made one more without saying so: an empty "Untitled form" in Drive, whose id is not known.',
  }),
  reason: Schema.Literals([
    "drive_silent",
    "not_closed",
    "others_can_open",
    "stopped",
  ]),
  sign_in_url: Schema.optionalKey(Schema.String).annotate({
    description:
      "With stopped, where a person signs in again when that is what it stopped on.",
  }),
}) {
  override get message() {
    const why =
      this.because === undefined
        ? WHY_NONE[this.reason]
        : `${WHY_NONE[this.reason]} (${this.because})`;
    const left = this.forms.map(
      ({ id, in_bin, title }) =>
        `The form ${id} ${BECAME[title]}, and ${in_bin ? "is in the bin" : "may not be in the bin"}${title === "still_in" ? ": whoever could open it still can until it is deleted for good" : ""}.`
    );
    const another = this.maybe_another
      ? ['There may be one more, an empty "Untitled form" in Drive.']
      : [];
    return [`No form was made: ${why}.`, ...left, ...another].join(" ");
  }
}

/** What a change can fail with. */
export const WriteFailure = Schema.Union([service.Failure, FieldNotTaken]);

/** What a change that runs, and leaves some of it to one that asks, can fail with. */
export const RunFailure = Schema.Union([WriteFailure, AsksFirst]);

/** The same for one that changes what is on a form. */
export const ChangeFailure = Schema.Union([RunFailure, CannotChange]);

/** What a function that asks the person can fail with. */
export const SendFailure = Schema.Union([
  WriteFailure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** What every function that waits for the person says of it. */
export const ASKS = "It runs only after the person approves exactly this call.";

/** What a change that runs says of what it replaces. */
export const HANDS_BACK =
  "All it replaces comes back as before: give that back to undo it, through the function that asks where this one refuses. Google Forms keeps no older version, and an answer that is lost loses before too, so read the form first when it matters.";

/** What a change that runs only on an unpublished form says of the others. */
export const ON_A_DRAFT = `Only on a form that is not published: on a published one it fails with AsksFirst, changing nothing, and ${ASKING.change} does it once the person approved it.`;

/** What of a text or a question Google's API does not show, so that nobody could put it back. */
export const UNSEEN = `Google's API does not show the formatting and links of a title or description, nor the rule a question's answers must meet, so nobody could put them back: a title or description that has text now, and a short answer, a paragraph or checkboxes given anew, fail with AsksFirst too, and ${ASKING.change} changes them.`;

/** Refuses a call whose line would not show whole whom or what it must. */
export const showsWhole = <I>(
  line: (input: I) => Line,
  instead = "everything this names: change less in one call, say it shorter, or let them do it in Google Forms"
) =>
  Schema.makeFilter((input: I) =>
    isWhole(line(input))
      ? true
      : `the person could not read whole, in the 256 characters they are shown, ${instead}`
  );

const READ =
  "The person reads it when approving, and nothing changes when it is otherwise.";
export const readNow = (description: string) => `${description} ${READ}`;

/** What the person knows a form by. */
export const formTitle = Schema.String.annotate({
  description: `The form's title now, as google-forms::forms::get gives it; empty when it has none. ${READ}`,
});
export const formName = Schema.String.annotate({
  description: `The form's name in Drive now: document_title in google-forms::forms::get, or name in google-drive::files::get. ${READ}`,
});
export const itemTitle = Schema.NullOr(Schema.String).annotate({
  description: `The item's title now, as google-forms::forms::get gives it; null when it has none. ${READ}`,
});
export const publishedNow = Schema.Boolean.annotate({
  description: `Whether the form is published now: publish_state.published in google-forms::forms::get, and true when publish_state is null. ${READ}`,
});
