// What a person can do in Google Forms that Google's Forms API does not offer. Each stands under
// the name it will keep and fails with NeedsAnotherRoute, naming the route that will do it, so
// the gap is visible to an agent instead of silent.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { account, Failure, formId, NeedsAnotherRoute } from "./shared.ts";

/** iii's browser worker driving Google's own form editor, signed in as the account. */
export const BROWSER =
  "iii's browser worker on Google's own form editor, once the account is signed in in the browser worker's profile";
/** The Google Drive API, through the google-drive worker. */
export const DRIVE = "the Google Drive API, through the google-drive worker";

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
    output: Schema.Struct({ done: Schema.Boolean }),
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

export const createFileUpload = defineFunction({
  ...refusingWrite({
    capability: "adding a file upload question",
    does: "Adds a question that takes files, saved to the form owner's Drive.",
    id: "google-forms::questions::create-file-upload",
    route: BROWSER,
  }),
  input: on({ index: optional(Schema.Int), title: Schema.String }),
});

export const setValidation = defineFunction({
  ...refusingWrite({
    capability: "response validation on a question",
    does: "Sets the rule an answer must meet, such as a number range, a length or a pattern, and the error shown.",
    id: "google-forms::questions::set-validation",
    route: BROWSER,
  }),
  input: on({
    error_text: optional(Schema.String),
    item_id: itemId,
    rule: Schema.String.annotate({
      description: "Such as 'number between 1 and 10'.",
    }),
  }),
});

export const setTheme = defineFunction({
  ...refusingWrite({
    capability: "the theme: colours, header image and fonts",
    does: "Sets a form's colours, header image and fonts.",
    id: "google-forms::forms::set-theme",
    route: BROWSER,
  }),
  input: on({
    background_color: optional(Schema.String),
    color: optional(Schema.String),
    font: optional(Schema.String),
  }),
});

export const setResponseOptions = defineFunction({
  ...refusingWrite({
    capability:
      "response options: one response per person, editing after submitting, seeing the summary, the confirmation message, the progress bar and shuffled questions",
    does: "Sets how people answer: one response each, editing after submitting, seeing results, the confirmation message, a progress bar, shuffled question order.",
    id: "google-forms::forms::set-response-options",
    route: BROWSER,
  }),
  input: on({
    allow_edit: optional(Schema.Boolean),
    confirmation_message: optional(Schema.String),
    limit_one_response: optional(Schema.Boolean),
    progress_bar: optional(Schema.Boolean),
    show_summary: optional(Schema.Boolean),
    shuffle_questions: optional(Schema.Boolean),
  }),
});

export const setClosedMessage = defineFunction({
  ...refusingWrite({
    capability: "the message shown when a form no longer accepts responses",
    does: "Sets what people see when the form takes no more answers.",
    id: "google-forms::forms::set-closed-message",
    route: BROWSER,
  }),
  input: on({ message: Schema.String }),
});

export const deleteResponses = defineFunction({
  ...refusingWrite({
    capability: "deleting responses",
    does: "Deletes one response, or every response when response_id is left out.",
    id: "google-forms::responses::delete",
    route: BROWSER,
  }),
  input: on({ response_id: optional(Id) }),
});

export const linkSheet = defineFunction({
  ...refusingWrite({
    capability: "choosing or creating the spreadsheet responses go to",
    does: "Sends a form's responses to a new or existing Google Sheet.",
    id: "google-forms::responses::link-sheet",
    route: BROWSER,
  }),
  input: on({ spreadsheet_id: optional(Id) }),
});

export const setEmailNotifications = defineFunction({
  ...refusingWrite({
    capability: "email notifications for new responses",
    does: "Turns the form owner's email about each new response on or off. google-forms::watches::create notifies a Pub/Sub topic instead.",
    id: "google-forms::notifications::set-email",
    route: BROWSER,
  }),
  input: on({ enabled: Schema.Boolean }),
});

export const shortLink = defineFunction({
  ...refusingRead({
    capability: "the short forms.gle link",
    does: "Answers the short link to a form.",
    id: "google-forms::forms::short-link",
    route: BROWSER,
  }),
  input: on({}),
});

export const prefilledLink = defineFunction({
  ...refusingRead({
    capability: "pre-filled links",
    does: "Answers a link that opens the form with some answers already filled in.",
    id: "google-forms::forms::prefilled-link",
    route: BROWSER,
  }),
  input: on({
    answers: Schema.Record(Schema.String, Schema.String).annotate({
      description: "Answers by question id.",
    }),
  }),
});

export const formHistory = defineFunction({
  ...refusingRead({
    capability: "version history",
    does: "Lists a form's earlier versions.",
    id: "google-forms::forms::history",
    route: BROWSER,
  }),
  input: on({}),
});

export const copyForm = defineFunction({
  ...refusingWrite({
    capability: "making a copy",
    does: "Copies a form, questions and settings, into a new one.",
    id: "google-forms::forms::copy",
    route: DRIVE,
  }),
  input: on({ name: optional(Schema.String) }),
});

export const trashForm = defineFunction({
  ...refusingWrite({
    capability: "moving a form to the bin",
    does: "Moves a form to the bin in Drive.",
    id: "google-forms::forms::trash",
    route: DRIVE,
  }),
  input: on({}),
});

export const renameForm = defineFunction({
  ...refusingWrite({
    capability: "renaming a form in Drive",
    does: "Changes the name a form has in Drive (its title is google-forms::forms::update).",
    id: "google-forms::forms::rename",
    route: DRIVE,
  }),
  input: on({ name: Schema.String }),
});

export const shareForm = defineFunction({
  ...refusingWrite({
    capability: "adding editors and choosing who may respond",
    does: "Adds an editor to a form, or a person or group who may respond.",
    id: "google-forms::forms::share",
    route: DRIVE,
  }),
  input: on({
    email: Schema.String,
    role: Schema.Literals(["editor", "responder"]),
  }),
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
  prefilledLink,
  formHistory,
  copyForm,
  trashForm,
  renameForm,
  shareForm,
] as const;
