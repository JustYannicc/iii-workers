// What a person can do in Google Sheets that Google's API does not offer. Each has its function
// already, under the name it will keep, so the gap is visible: today it fails with NotOffered,
// naming the route planned for it (iii's browser worker on Google's own page, or another API).
// When a route is built, the function's contract stays and only its handler changes.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, Range, sheet_id, spreadsheet_id } from "./shared.ts";

/** Google's API does not offer this; the route planned for it is named. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability}: ${this.reason} Planned route: ${this.route}`;
  }
}

export const Done = Schema.Struct({ done: Schema.Boolean });

const offset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Where an image or a drawing over the cells sits: its top-left cell, counted from 0. */
const Anchor = Schema.Struct({
  column: offset,
  offset_x: Schema.optionalKey(offset.annotate({ description: "Pixels." })),
  offset_y: Schema.optionalKey(offset.annotate({ description: "Pixels." })),
  row: offset,
  sheet_id,
});
const Size = Schema.Struct({
  height: offset.annotate({ description: "Pixels." }),
  width: offset.annotate({ description: "Pixels." }),
});

/** What every refusing function shares: its failures, and a description that says it refuses. */
export const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NotOffered, which names the planned route.`,
  error: Schema.Union([Failure, NotOffered]),
});

export const restoreVersion = defineFunction({
  ...writes,
  ...refusing(
    "Restores an earlier version of a spreadsheet from its version history."
  ),
  id: "google-sheets::versions::restore",
  input: Schema.Struct({ account, spreadsheet_id, version_id: Schema.String }),
  output: Done,
});

export const nameVersion = defineFunction({
  ...writes,
  ...refusing(
    "Names the current version in the spreadsheet's version history."
  ),
  id: "google-sheets::versions::name",
  input: Schema.Struct({
    account,
    name: Schema.String.check(Schema.isMinLength(1)),
    spreadsheet_id,
  }),
  output: Done,
});

export const cellHistory = defineFunction({
  ...reads,
  ...refusing(
    "Lists who changed a cell, when, and from what to what (Show edit history)."
  ),
  id: "google-sheets::cells::history",
  input: Schema.Struct({
    account,
    cell: Range.annotate({ description: "One cell, such as Sheet1!B4." }),
    spreadsheet_id,
  }),
  output: Schema.Struct({
    edits: Schema.Array(
      Schema.Struct({
        at: Schema.String,
        by: Schema.String,
        value: Schema.NullOr(Schema.String),
      })
    ),
  }),
});

const NamedFunction = Schema.Struct({
  arguments: Schema.Array(Schema.String),
  definition: Schema.String.annotate({
    description: "Such as LAMBDA(x, x*2).",
  }),
  description: Schema.optionalKey(Schema.String),
  name: Schema.String,
});

export const listNamedFunctions = defineFunction({
  ...reads,
  ...refusing(
    "Lists the spreadsheet's named functions (Data > Named functions)."
  ),
  id: "google-sheets::named-functions::list",
  input: Schema.Struct({ account, spreadsheet_id }),
  output: Schema.Struct({ functions: Schema.Array(NamedFunction) }),
});

export const createNamedFunction = defineFunction({
  ...writes,
  ...refusing("Adds a named function to the spreadsheet."),
  id: "google-sheets::named-functions::create",
  input: Schema.Struct({ account, function: NamedFunction, spreadsheet_id }),
  output: Done,
});

export const insertImage = defineFunction({
  ...writes,
  ...refusing(
    "Places an image over the cells of a tab. An image inside a cell needs no route: write =IMAGE(url) with google-sheets::values::update and USER_ENTERED."
  ),
  id: "google-sheets::images::insert",
  input: Schema.Struct({
    account,
    anchor: Anchor,
    image_url: Schema.String,
    size: Schema.optionalKey(Size),
    spreadsheet_id,
  }),
  output: Done,
});

export const insertDrawing = defineFunction({
  ...writes,
  ...refusing("Places a drawing over the cells of a tab."),
  id: "google-sheets::drawings::insert",
  input: Schema.Struct({
    account,
    anchor: Anchor,
    drawing: Schema.String.annotate({
      description: "What to draw: shapes, lines and text, in words.",
    }),
    size: Schema.optionalKey(Size),
    spreadsheet_id,
  }),
  output: Done,
});

export const createScript = defineFunction({
  ...writes,
  ...refusing(
    "Adds an Apps Script project to the spreadsheet (Extensions > Apps Script), for macros and custom functions."
  ),
  id: "google-sheets::scripts::create",
  input: Schema.Struct({ account, spreadsheet_id, title: Schema.String }),
  output: Schema.Struct({ script_id: Schema.String }),
});

export const linkForm = defineFunction({
  ...writes,
  ...refusing(
    "Makes a Google Form whose responses land in the spreadsheet (Tools > Create a new form), or links an existing form to it."
  ),
  id: "google-sheets::forms::link",
  input: Schema.Struct({
    account,
    form_id: Schema.optionalKey(Schema.String),
    spreadsheet_id,
  }),
  output: Schema.Struct({ form_id: Schema.String, sheet_id: Schema.Int }),
});

export const setNotifications = defineFunction({
  ...writes,
  ...refusing(
    "Sets when Google emails the person about the spreadsheet: on any change, or on form submissions (Tools > Notification settings)."
  ),
  id: "google-sheets::notifications::set",
  input: Schema.Struct({
    account,
    on: Schema.Literals(["changes", "form-submissions"]),
    spreadsheet_id,
    when: Schema.Literals(["immediately", "daily", "never"]),
  }),
  output: Done,
});

export const checkSpelling = defineFunction({
  ...reads,
  ...refusing(
    "Lists spelling suggestions for the spreadsheet (Tools > Spelling)."
  ),
  id: "google-sheets::spelling::check",
  input: Schema.Struct({
    account,
    range: Schema.optionalKey(Range),
    spreadsheet_id,
  }),
  output: Schema.Struct({
    suggestions: Schema.Array(
      Schema.Struct({
        cell: Schema.String,
        suggestion: Schema.String,
        word: Schema.String,
      })
    ),
  }),
});

export const askGemini = defineFunction({
  ...writes,
  ...refusing(
    "Asks Gemini in Sheets about the spreadsheet, or to organize, chart or summarize it, as the side panel does."
  ),
  id: "google-sheets::gemini::ask",
  input: Schema.Struct({ account, prompt: Schema.String, spreadsheet_id }),
  output: Schema.Struct({ answer: Schema.String }),
});

export const extractChips = defineFunction({
  ...writes,
  ...refusing(
    "Fills a column with details taken from smart chips (Data > Data extraction), such as a person chip's email or a file chip's owner."
  ),
  id: "google-sheets::chips::extract",
  input: Schema.Struct({
    account,
    fields: Schema.Array(Schema.String),
    range: Range,
    spreadsheet_id,
  }),
  output: Done,
});

export const exportSpreadsheet = defineFunction({
  ...reads,
  description:
    "Downloads a Google Sheet as a file, base64-encoded, through the google-drive worker: xlsx or pdf of the whole spreadsheet, or csv of its first tab. One tab (sheet_id), ods, tsv and zipped HTML are not offered yet: they fail with NotOffered, which names the planned route. Larger than connect passes on is AnswerTooLarge; a first tab longer than 2,000,000 characters of CSV is refused.",
  error: Schema.Union([Failure, NotOffered]),
  id: "google-sheets::spreadsheets::export",
  input: Schema.Struct({
    account,
    format: Schema.Literals([
      "xlsx",
      "ods",
      "pdf",
      "csv",
      "tsv",
      "zip",
    ]).annotate({
      description:
        "zip is the spreadsheet as HTML pages, zipped, as File > Download offers.",
    }),
    sheet_id: Schema.optionalKey(sheet_id),
    spreadsheet_id,
  }),
  output: Schema.Struct({
    base64: Schema.String,
    content_type: Schema.String,
    file_name: Schema.String,
  }),
});

export const publishSpreadsheet = defineFunction({
  ...writes,
  ...refusing(
    "Publishes the spreadsheet to the web for anyone with the link (File > Share > Publish to web), or stops publishing it."
  ),
  id: "google-sheets::spreadsheets::publish",
  input: Schema.Struct({ account, published: Schema.Boolean, spreadsheet_id }),
  output: Schema.Struct({ url: Schema.NullOr(Schema.String) }),
});

export const getActivity = defineFunction({
  ...reads,
  ...refusing(
    "Lists who viewed the spreadsheet and when, and its view trends (Tools > Activity dashboard)."
  ),
  id: "google-sheets::activity::get",
  input: Schema.Struct({ account, spreadsheet_id }),
  output: Schema.Struct({
    viewers: Schema.Array(
      Schema.Struct({ last_viewed_at: Schema.String, person: Schema.String })
    ),
  }),
});

export const createTimeline = defineFunction({
  ...writes,
  ...refusing(
    "Adds a timeline view of a range's dated rows (Insert > Timeline)."
  ),
  id: "google-sheets::timelines::create",
  input: Schema.Struct({ account, range: Range, spreadsheet_id }),
  output: Schema.Struct({ sheet_id: Schema.Int }),
});

export const installAddOn = defineFunction({
  ...writes,
  ...refusing(
    "Installs a Google Workspace Marketplace add-on for Sheets (Extensions > Add-ons)."
  ),
  id: "google-sheets::add-ons::install",
  input: Schema.Struct({ account, add_on: Schema.String, spreadsheet_id }),
  output: Done,
});
