// What a person can do in Google Forms that Google's Forms API does not offer. Each has its
// function already, under the name it will keep, with the input and output it will have once its
// route is built, so a caller's code does not change that day; until then it fails with
// NeedsAnotherRoute, naming the route planned for it.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads } from "google-suite";
import { refused, change } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import { line } from "person-approval/line";

import { plannedLine } from "../form-lines.ts";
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

const refuses = ({ capability }: Refusal) =>
  `Google's Forms API does not offer ${capability}.`;

/** The parts of a refusing function. */
const refusingWrite = (spec: Refusal & { readonly title: string }) => ({
  ...refusal(spec),
  title: spec.title,
  refuses: refuses(spec),
});
/** The parts of a refusing function that only reads. */
const refusingRead = (spec: Refusal) => ({ ...reads, ...refusal(spec) });

const on = <const F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ account, id: formId, ...fields });

const itemId = Id.annotate({ description: "The item's id." });
const optional = Schema.optionalKey;
const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));
const Color = Schema.String.check(
  Schema.isPattern(/^#[0-9A-Fa-f]{6}$/u)
).annotate({ description: "As #RRGGBB." });
const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const TextStyle = Schema.Struct({
  family: optional(
    Schema.String.annotate({ description: "Such as Roboto or Lora." })
  ),
  size: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 36, minimum: 9 }))
  ),
});

export const {
  contract: createFileUpload,
  describe: describeCreateFileUpload,
} = refused({
  ...refusingWrite({
    title: "Ask for a file (not offered)",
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
  line: plannedLine(line`Add a question that takes files to a form`),
  onBehalf: "sends",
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

export const { contract: setValidation, describe: describeSetValidation } =
  refused({
    ...refusingWrite({
      title: "Check answers as typed (not offered)",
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
    line: plannedLine(line`Set the rule an answer must meet`),
    onBehalf: "sends",
    output: Changed,
  });

export const { contract: setTheme, describe: describeSetTheme } = refused({
  ...refusingWrite({
    title: "Change the look (not offered)",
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
  line: plannedLine(line`Set a form's colours, fonts and header image`),
  onBehalf: "sends",
  output: Changed,
});

export const {
  contract: setResponseOptions,
  describe: describeSetResponseOptions,
} = refused({
  ...refusingWrite({
    title: "Change who may answer (not offered)",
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
  line: plannedLine(line`Set how people answer a form and what they see after`),
  onBehalf: "sends",
  output: Changed,
});

export const {
  contract: setClosedMessage,
  describe: describeSetClosedMessage,
} = refused({
  ...refusingWrite({
    title: "Set the closing message (not offered)",
    capability: "the message shown when a form no longer accepts responses",
    does: "Sets what people see when the form takes no more answers.",
    id: "google-forms::forms::set-closed-message",
    route: BROWSER,
  }),
  input: on({ message: Schema.String }),
  line: plannedLine(line`Set what people read on a closed form`),
  onBehalf: "sends",
  output: Changed,
});

export const { contract: deleteResponses, describe: describeDeleteResponses } =
  refused({
    ...refusingWrite({
      title: "Delete an answer (not offered)",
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
    line: plannedLine(line`Delete answers to a form for good`),
    onBehalf: "sends",
    output: Schema.Struct({ deleted: Schema.Int }),
  });

export const { contract: linkSheet, describe: describeLinkSheet } = refused({
  ...refusingWrite({
    title: "Send answers to a sheet (not offered)",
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
  line: plannedLine(line`Choose the Google Sheet a form's answers go to`),
  onBehalf: "sends",
  output: Schema.Struct({
    id: Schema.String,
    linked_sheet_id: Schema.NullOr(Schema.String),
  }),
});

export const setEmailNotifications = change({
  ...refusingWrite({
    title: "Set answer emails (not offered)",
    capability: "email notifications for new responses",
    does: "Turns the signed-in account's own email about each new response on or off (each editor sets their own). google-forms::watches::create notifies a Pub/Sub topic instead.",
    id: "google-forms::notifications::set-email",
    route: BROWSER,
  }),
  input: on({ enabled: Schema.Boolean }),
  output: Schema.Struct({ enabled: Schema.Boolean, id: Schema.String }),
});

export const shortLink = defineFunction({
  title: "Make a short link (not offered)",
  ...refusingRead({
    capability: "the short forms.gle link",
    does: "Answers the short link to a form.",
    id: "google-forms::forms::short-link",
    route: BROWSER,
  }),
  input: on({}),
  output: Schema.Struct({ link: Schema.String }),
});

export const { contract: sendForm, describe: describeSendForm } = refused({
  ...refusingWrite({
    title: "Email a form (not offered)",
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
  line: plannedLine(line`Email a form to people`),
  onBehalf: "sends",
  output: Schema.Struct({ sent_to: Schema.Array(Schema.String) }),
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
] as const;
