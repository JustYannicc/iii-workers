// What a person can do in Google Forms that Google's Forms API does not offer. Each has its
// function already, under the name it will keep, with the input and output it will have once its
// route is built, so a caller's code does not change that day; until then it fails with
// NeedsAnotherRoute, naming the route planned for it.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import {
  account,
  Changed,
  Failure,
  formId,
  NeedsAnotherRoute,
} from "./shared.ts";

/** iii's browser worker driving Google's own form editor, signed in as the account. */
export const BROWSER =
  "iii's browser worker on Google's own form editor, once the account is signed in in the browser worker's profile";
/** The Google Drive API, through the google-drive worker. */
export const DRIVE = "the Google Drive API, through the google-drive worker";
/** iii's email worker, sending the form's responder link. */
export const EMAIL =
  "iii's email worker (email::send) with the form's responder link";

/** The capability and route of each refusing function, by its id, for its handler. */
export const PLANNED = new Map<string, { capability: string; route: string }>();

interface Refusal {
  readonly id: string;
  readonly does: string;
  readonly capability: string;
  readonly route: string;
}

const refusal = (spec: Refusal) => {
  PLANNED.set(spec.id, { capability: spec.capability, route: spec.route });
  return {
    description: `${spec.does} Google's Forms API does not offer this: it fails with NeedsAnotherRoute until the planned route, ${spec.route}, is built.`,
    error: Schema.Union([Failure, NeedsAnotherRoute]),
    id: spec.id,
  };
};

/** The parts of a refusing function that changes something, if it worked. */
const refusingWrite = (spec: Refusal) => ({ ...writes, ...refusal(spec) });
/** The parts of a refusing function that only reads. */
const refusingRead = (spec: Refusal) => ({ ...reads, ...refusal(spec) });

const on = <const F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ account, id: formId, ...fields });

const itemId = Id.annotate({ description: "The item's id." });
const optional = Schema.optionalKey;
const Color = Schema.String.check(
  Schema.isPattern(/^#[0-9A-Fa-f]{6}$/u)
).annotate({ description: "As #RRGGBB." });
const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));
const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const createFileUpload = defineFunction({
  ...refusingWrite({
    capability: "adding a file upload question",
    does: "Adds a question that takes files, saved to the form owner's Drive; responders must sign in to Google.",
    id: "google-forms::questions::create-file-upload",
    route: BROWSER,
  }),
  input: on({
    description: optional(Schema.String),
    file_types: optional(
      Schema.Array(
        Schema.Literals([
          "document",
          "presentation",
          "spreadsheet",
          "drawing",
          "pdf",
          "image",
          "video",
          "audio",
        ])
      ).annotate({
        description: "Only these kinds of file; any kind unless given.",
      })
    ),
    index: optional(Index),
    max_file_size_mb: optional(
      Schema.Literals([1, 10, 100, 1000, 10_000]).annotate({
        description: "The largest file, in MB: 1, 10, 100, 1000 or 10000.",
      })
    ),
    max_files: optional(Schema.Literals([1, 5, 10])),
    required: optional(Schema.Boolean),
    title: Schema.String,
  }),
  output: Schema.Struct({
    ...Changed.fields,
    item_id: Schema.String,
    question_id: Schema.String,
  }),
});

export const setValidation = defineFunction({
  ...refusingWrite({
    capability: "response validation on a question",
    does: "Sets the rule an answer must meet, and the error shown when it does not; or removes it.",
    id: "google-forms::questions::set-validation",
    route: BROWSER,
  }),
  input: on({
    error_text: optional(Schema.String),
    item_id: itemId,
    rule: Schema.NullOr(
      Schema.Struct({
        condition: Schema.String.annotate({
          description:
            "As the editor names it: for number, such as greater_than, between, is_number, whole_number; for text, contains, does_not_contain, email, url; for length, maximum or minimum; for regex, contains, matches; for checkboxes, at_least, at_most, exactly.",
        }),
        kind: Schema.Literals([
          "number",
          "text",
          "length",
          "regex",
          "checkboxes",
        ]),
        values: Schema.Array(Schema.String).annotate({
          description: "The condition's values: none, one, or two for between.",
        }),
      })
    ).annotate({ description: "null removes the validation." }),
  }),
  output: Changed,
});

export const setTheme = defineFunction({
  ...refusingWrite({
    capability: "the theme: colours, header image and fonts",
    does: "Sets a form's theme colour, background colour, header image and fonts.",
    id: "google-forms::forms::set-theme",
    route: BROWSER,
  }),
  input: on({
    background_color: optional(Color),
    color: optional(Color),
    fonts: optional(
      Schema.Struct({
        header: optional(Schema.String),
        question: optional(Schema.String),
        text: optional(Schema.String),
      }).annotate({ description: "Font families, such as Roboto or Lora." })
    ),
    header_image_url: optional(Schema.String),
  }),
  output: Changed,
});

export const setResponseOptions = defineFunction({
  ...refusingWrite({
    capability:
      "response options: one response per person, editing after submitting, seeing the summary, the confirmation message, the progress bar and shuffled questions",
    does: "Sets how people answer: one response each, editing after submitting, seeing results, a link to answer again, the confirmation message, a progress bar, shuffled question order.",
    id: "google-forms::forms::set-response-options",
    route: BROWSER,
  }),
  input: on({
    allow_edit: optional(Schema.Boolean),
    confirmation_message: optional(Schema.String),
    limit_one_response: optional(Schema.Boolean),
    link_to_submit_another: optional(Schema.Boolean),
    progress_bar: optional(Schema.Boolean),
    show_summary: optional(Schema.Boolean),
    shuffle_questions: optional(Schema.Boolean),
  }),
  output: Changed,
});

export const setClosedMessage = defineFunction({
  ...refusingWrite({
    capability: "the message shown when a form no longer accepts responses",
    does: "Sets what people see when the form takes no more answers.",
    id: "google-forms::forms::set-closed-message",
    route: BROWSER,
  }),
  input: on({ message: Schema.String }),
  output: Changed,
});

export const deleteResponses = defineFunction({
  ...refusingWrite({
    capability: "deleting responses",
    does: "Deletes the responses named, or every response with all: true. It cannot be undone.",
    id: "google-forms::responses::delete",
    route: BROWSER,
  }),
  input: on({
    all: optional(Schema.Literal(true)),
    response_ids: optional(Schema.Array(Id).check(Schema.isMinLength(1))),
  }).check(
    Schema.makeFilter((input) =>
      (input.all === undefined) === (input.response_ids === undefined)
        ? "give response_ids, or all: true"
        : true
    )
  ),
  output: Schema.Struct({ deleted: Schema.Int }),
});

export const linkSheet = defineFunction({
  ...refusingWrite({
    capability: "choosing or creating the spreadsheet responses go to",
    does: "Sends a form's responses to an existing Google Sheet, a new one, or none.",
    id: "google-forms::responses::link-sheet",
    route: BROWSER,
  }),
  input: on({
    target: Schema.Union([
      Schema.Struct({ spreadsheet_id: Id }),
      Schema.Struct({ new_title: Schema.String }),
      Schema.Struct({ unlink: Schema.Literal(true) }),
    ]),
  }),
  output: Schema.Struct({
    id: Schema.String,
    linked_sheet_id: Schema.NullOr(Schema.String),
  }),
});

export const setEmailNotifications = defineFunction({
  ...refusingWrite({
    capability: "email notifications for new responses",
    does: "Turns the form owner's email about each new response on or off. google-forms::watches::create notifies a Pub/Sub topic instead.",
    id: "google-forms::notifications::set-email",
    route: BROWSER,
  }),
  input: on({ enabled: Schema.Boolean }),
  output: Schema.Struct({ enabled: Schema.Boolean, id: Schema.String }),
});

export const shortLink = defineFunction({
  ...refusingRead({
    capability: "the short forms.gle link",
    does: "Answers the short link to a form.",
    id: "google-forms::forms::short-link",
    route: BROWSER,
  }),
  input: on({}),
  output: Schema.Struct({ link: Schema.String }),
});

export const sendForm = defineFunction({
  ...refusingWrite({
    capability: "sending a form by email",
    does: "Emails the form to people, with its link or the form itself in the message, as the editor's Send does.",
    id: "google-forms::forms::send",
    route: EMAIL,
  }),
  input: on({
    include_form: optional(
      Schema.Boolean.annotate({
        description:
          "Put the questions in the email; only a link unless given.",
      })
    ),
    message: optional(Schema.String),
    subject: optional(Schema.String),
    to: Schema.Array(Email).check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ sent_to: Schema.Array(Schema.String) }),
});

export const copyForm = defineFunction({
  ...refusingWrite({
    capability: "making a copy",
    does: "Copies a form, questions and settings, into a new one, without its responses.",
    id: "google-forms::forms::copy",
    route: DRIVE,
  }),
  input: on({
    folder_id: optional(
      Id.annotate({
        description: "A Drive folder; the original's unless given.",
      })
    ),
    name: optional(Schema.String),
  }),
  output: Schema.Struct({ edit_link: Schema.String, id: Schema.String }),
});

export const trashForm = defineFunction({
  ...refusingWrite({
    capability: "moving a form to the bin",
    does: "Moves a form to the bin in Drive, or out of it again.",
    id: "google-forms::forms::trash",
    route: DRIVE,
  }),
  input: on({
    restore: optional(
      Schema.Boolean.annotate({ description: "true takes it out of the bin." })
    ),
  }),
  output: Schema.Struct({ id: Schema.String, trashed: Schema.Boolean }),
});

export const renameForm = defineFunction({
  ...refusingWrite({
    capability: "renaming a form in Drive",
    does: "Changes the name a form has in Drive (its title is google-forms::forms::update).",
    id: "google-forms::forms::rename",
    route: DRIVE,
  }),
  input: on({ name: Schema.String.check(Schema.isMinLength(1)) }),
  output: Schema.Struct({ id: Schema.String, name: Schema.String }),
});

export const shareForm = defineFunction({
  ...refusingWrite({
    capability: "adding editors and choosing who may respond",
    does: "Adds an editor to a form, or lets a person, group, domain or anyone with the link respond.",
    id: "google-forms::forms::share",
    route: DRIVE,
  }),
  input: on({
    domain: optional(Schema.String),
    email: optional(Email),
    message: optional(Schema.String),
    notify: optional(Schema.Boolean),
    role: Schema.Literals(["editor", "responder"]),
    type: Schema.Literals(["user", "group", "domain", "anyone"]),
  }).check(
    Schema.makeFilter((input) => {
      const needs =
        input.type === "user" || input.type === "group"
          ? input.email !== undefined
          : input.type !== "domain" || input.domain !== undefined;
      return needs
        ? true
        : "a user or group needs email; a domain needs domain";
    })
  ),
  output: Schema.Struct({ permission_id: Schema.String }),
});

/** Every function that waits for another route, for the worker to serve. */
export const ROUTES = [
  createFileUpload,
  setValidation,
  setTheme,
  setResponseOptions,
  setClosedMessage,
  deleteResponses,
  linkSheet,
  setEmailNotifications,
  shortLink,
  sendForm,
  copyForm,
  trashForm,
  renameForm,
  shareForm,
] as const;
