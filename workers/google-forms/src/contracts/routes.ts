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
const TextStyle = Schema.Struct({
  family: optional(
    Schema.String.annotate({ description: "Such as Roboto or Lora." })
  ),
  size: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 36, minimum: 9 }))
  ),
});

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

// The kinds of validation the editor offers and their conditions.
const rule = <
  const K extends string,
  const C extends readonly [string, ...string[]],
>(
  kind: K,
  conditions: C
) =>
  Schema.Struct({
    condition: Schema.Literals(conditions),
    kind: Schema.Literal(kind),
    values: Schema.Array(Schema.String),
  });

/** How many values a condition takes: two for a range, none for a check of form, else one. */
const valuesFor = (condition: string) => {
  if (condition === "between" || condition === "not_between") {
    return 2;
  }
  return ["is_number", "whole_number", "email", "url"].includes(condition)
    ? 0
    : 1;
};

const Rule = Schema.Union([
  rule("number", [
    "greater_than",
    "greater_than_or_equal_to",
    "less_than",
    "less_than_or_equal_to",
    "equal_to",
    "not_equal_to",
    "between",
    "not_between",
    "is_number",
    "whole_number",
  ]),
  rule("text", ["contains", "does_not_contain", "email", "url"]),
  rule("length", ["maximum", "minimum"]),
  rule("regex", ["contains", "does_not_contain", "matches", "does_not_match"]),
  rule("checkboxes", ["at_least", "at_most", "exactly"]),
]).check(
  Schema.makeFilter((given) =>
    given.values.length === valuesFor(given.condition)
      ? true
      : `${given.kind} ${given.condition} takes ${valuesFor(given.condition)} value(s)`
  )
);

export const setValidation = defineFunction({
  ...refusingWrite({
    capability: "response validation on a question",
    does: "Sets the rule an answer must meet, and the error shown when it does not; or removes it. The kinds and conditions are the editor's: number, text, length, regex (short answer and paragraph) and checkboxes.",
    id: "google-forms::questions::set-validation",
    route: BROWSER,
  }),
  input: on({
    error_text: optional(Schema.String),
    item_id: itemId,
    rule: Schema.NullOr(Rule).annotate({
      description: "null removes the validation.",
    }),
  }),
  output: Changed,
});

export const setTheme = defineFunction({
  ...refusingWrite({
    capability: "the theme: colours, header image and fonts",
    does: "Sets a form's theme colour, the background shade made from it, its header image and the font of each text style.",
    id: "google-forms::forms::set-theme",
    route: BROWSER,
  }),
  input: on({
    background: optional(
      Schema.Literals(["light", "medium", "dark", "grey"]).annotate({
        description: "The editor offers shades of the theme colour, and grey.",
      })
    ),
    color: optional(Color),
    fonts: optional(
      Schema.Struct({
        header: optional(TextStyle),
        question: optional(TextStyle),
        text: optional(TextStyle),
      })
    ),
    header_image_url: optional(
      Schema.NullOr(Schema.String).annotate({ description: "null removes it." })
    ),
  }),
  output: Changed,
});

export const setResponseOptions = defineFunction({
  ...refusingWrite({
    capability:
      "response options: one response per person, editing after submitting, seeing the summary, the confirmation message, the progress bar and shuffled questions",
    does: "Sets how people answer: one response each, editing after submitting, seeing results, a link to answer again, a copy of their answers, autosave, the confirmation message, a progress bar, shuffled question order.",
    id: "google-forms::forms::set-response-options",
    route: BROWSER,
  }),
  input: on({
    allow_edit: optional(Schema.Boolean),
    confirmation_message: optional(Schema.String),
    limit_one_response: optional(Schema.Boolean),
    disable_autosave: optional(Schema.Boolean),
    link_to_submit_another: optional(Schema.Boolean),
    progress_bar: optional(Schema.Boolean),
    show_summary: optional(Schema.Boolean),
    send_responders_copy: optional(
      Schema.Literals(["off", "when_requested", "always"])
    ),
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
    new_title: optional(Schema.String.check(Schema.isMinLength(1))),
    spreadsheet_id: optional(Id),
    unlink: optional(Schema.Literal(true)),
  }).check(
    Schema.makeFilter((input) =>
      [input.spreadsheet_id, input.new_title, input.unlink].filter(
        (given) => given !== undefined
      ).length === 1
        ? true
        : "give one of spreadsheet_id, new_title or unlink"
    )
  ),
  output: Schema.Struct({
    id: Schema.String,
    linked_sheet_id: Schema.NullOr(Schema.String),
  }),
});

export const setEmailNotifications = defineFunction({
  ...refusingWrite({
    capability: "email notifications for new responses",
    does: "Turns the signed-in account's own email about each new response on or off (each editor sets their own). google-forms::watches::create notifies a Pub/Sub topic instead.",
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
    does: "Emails the form to people from the account itself, with its link or the form in the message, as the editor's Send does. A plain link can also go out with google-forms::forms::get's responder_link and a mail worker.",
    id: "google-forms::forms::send",
    route: BROWSER,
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
      const person = input.type === "user" || input.type === "group";
      if (person !== (input.email !== undefined)) {
        return "email goes with a user or group, and only with them";
      }
      return (input.type === "domain") === (input.domain !== undefined)
        ? true
        : "domain goes with type domain, and only with it";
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
