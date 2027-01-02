// What a person can do in Google Sheets that Google's API does not offer. Each has its function
// already, under the name it will keep, so the gap is visible: today it fails with NotOffered,
// naming the route planned for it (iii's browser worker on Google's own page, or another API).
// When a route is built, the function's contract stays and only its handler changes.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { ReadFailure } from "google-drive/contracts";
import { reads } from "google-suite";
import { change, refused } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import { approvalLine, cut, exact, line } from "person-approval/line";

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

export const { contract: restoreVersion, describe: describeRestoreVersion } =
  refused({
    title: "Restore a version (not offered)",
    ...refusing(
      "Restores an earlier version of a spreadsheet from its version history."
    ),
    id: "google-sheets::versions::restore",
    input: Schema.Struct({
      account,
      spreadsheet_id,
      version_id: Schema.String,
    }),
    output: Done,
    line: (input) =>
      approvalLine(
        line`Put the version ${exact(input.version_id)} of the Google Sheet with the id ${exact(input.spreadsheet_id)} back, for everyone who can open it: the edit history of its cells is lost`,
        { account: input.account }
      ),
    onBehalf: "sends",
    refuses:
      "Drive's revisions API lists a spreadsheet's versions and exports them, but cannot make one current again.",
  });

export const nameVersion = change({
  title: "Name a version (not offered)",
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
  refuses:
    "Neither the Sheets nor the Drive API can name a version of a Google Sheet.",
});

export const cellHistory = defineFunction({
  title: "Show a cell's history (not offered)",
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
  title: "List named functions (not offered)",
  ...reads,
  ...refusing(
    "Lists the spreadsheet's named functions (Data > Named functions)."
  ),
  id: "google-sheets::named-functions::list",
  input: Schema.Struct({ account, spreadsheet_id }),
  output: Schema.Struct({ functions: Schema.Array(NamedFunction) }),
});

export const createNamedFunction = change({
  title: "Create a named function (not offered)",
  ...refusing("Adds a named function to the spreadsheet."),
  id: "google-sheets::named-functions::create",
  input: Schema.Struct({
    account,
    function: NamedFunction,
    spreadsheet_id,
  }),
  output: Done,
  refuses: "The Sheets API does not write named functions.",
});

export const insertImage = change({
  title: "Insert a picture (not offered)",
  ...refusing(
    "Places an image over the cells of a tab. An image inside a cell needs no route: google-sheets::values::update-any-formula types =IMAGE(url), once the person approved it."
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
  refuses:
    "The Sheets API places charts over cells but not images; Apps Script's Sheet.insertImage does, behind a second origin. An image in a cell works now: =IMAGE(url) through google-sheets::values::update-any-formula, which asks the person.",
});

export const insertDrawing = change({
  title: "Insert a drawing (not offered)",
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
  refuses: "Google's APIs do not make drawings in a spreadsheet.",
});

export const createScript = change({
  title: "Create a script (not offered)",
  ...refusing(
    "Adds an Apps Script project to the spreadsheet (Extensions > Apps Script), for macros and custom functions."
  ),
  id: "google-sheets::scripts::create",
  input: Schema.Struct({ account, spreadsheet_id, title: Schema.String }),
  output: Schema.Struct({ script_id: Schema.String }),
  refuses:
    "The Apps Script API makes a project bound to a spreadsheet (projects.create with parentId), but it lives at script.googleapis.com, a second origin connect cannot send to from this service, and needs the script.projects scope this worker does not ask for.",
});

export const { contract: linkForm, describe: describeLinkForm } = refused({
  title: "Link a form (not offered)",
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
  line: (input) =>
    approvalLine(
      line`${input.form_id === undefined ? line`Make a Google Form` : line`Link the Google Form with the id ${exact(input.form_id)}`} whose answers land in the Google Sheet with the id ${exact(input.spreadsheet_id)}`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses:
    "The Forms API makes forms but cannot set where their responses go; Apps Script's Form.setDestination can, behind a second origin.",
});

export const setNotifications = change({
  title: "Set notifications (not offered)",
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
  refuses: "Google's APIs do not offer a spreadsheet's notification rules.",
});

export const checkSpelling = defineFunction({
  title: "Check spelling (not offered)",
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

export const { contract: askGemini, describe: describeAskGemini } = refused({
  title: "Ask Gemini (not offered)",
  ...refusing(
    "Asks Gemini in Sheets about the spreadsheet, or to organize, chart or summarize it, as the side panel does."
  ),
  id: "google-sheets::gemini::ask",
  input: Schema.Struct({ account, prompt: Schema.String, spreadsheet_id }),
  output: Schema.Struct({ answer: Schema.String }),
  line: (input) =>
    approvalLine(
      line`Ask Gemini in the Google Sheet with the id ${exact(input.spreadsheet_id)}, which may change it: ${cut(input.prompt)}`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses:
    "Gemini in Sheets has no API; the Gemini API cannot open the person's spreadsheet as the side panel does.",
});

export const extractChips = change({
  title: "Read details from a chip (not offered)",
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
  refuses:
    "The Sheets API reads and writes chips, but not the data extraction columns.",
});

export const exportSpreadsheet = defineFunction({
  title: "Download a spreadsheet",
  ...reads,
  description:
    "Downloads a Google Sheet as a file, base64-encoded, through the google-drive worker: xlsx or pdf of the whole spreadsheet, or csv of its first tab. For csv, Google's tools give plain text instead (a .txt file, see left_out). One tab (sheet_id), ods, tsv and zipped HTML are not offered yet: they fail with NotOffered, which names the planned route. Larger than connect passes on is AnswerTooLarge; a first tab longer than 2,000,000 characters of CSV is refused.",
  error: Schema.Union([ReadFailure, NotOffered]),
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
    blanked,
    left_out: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "What Google may have left out of the spreadsheet, including later tabs.",
      })
    ),
    content_type: Schema.String,
    file_name: Schema.String,
  }),
});

export const {
  contract: publishSpreadsheet,
  describe: describePublishSpreadsheet,
} = refused({
  title: "Publish a spreadsheet (not offered)",
  ...refusing(
    "Publishes the spreadsheet to the web for anyone with the link (File > Share > Publish to web), or stops publishing it."
  ),
  id: "google-sheets::spreadsheets::publish",
  input: Schema.Struct({ account, published: Schema.Boolean, spreadsheet_id }),
  output: Schema.Struct({ url: Schema.NullOr(Schema.String) }),
  line: (input) =>
    approvalLine(
      line`${input.published ? line`PUBLISH to the web, for anyone,` : line`Stop publishing`} the Google Sheet with the id ${exact(input.spreadsheet_id)}`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses:
    "Publishing is Drive's (revisions.update with published), which needs a Drive scope this worker does not ask for.",
});

export const getActivity = defineFunction({
  title: "Show who viewed it (not offered)",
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

export const createTimeline = change({
  title: "Create a timeline (not offered)",
  ...refusing(
    "Adds a timeline view of a range's dated rows (Insert > Timeline)."
  ),
  id: "google-sheets::timelines::create",
  input: Schema.Struct({ account, range: Range, spreadsheet_id }),
  output: Schema.Struct({ sheet_id: Schema.Int }),
  refuses: "The Sheets API does not make timeline views.",
});

export const { contract: installAddOn, describe: describeInstallAddOn } =
  refused({
    title: "Install an add-on (not offered)",
    ...refusing(
      "Installs a Google Workspace Marketplace add-on for Sheets (Extensions > Add-ons)."
    ),
    id: "google-sheets::add-ons::install",
    input: Schema.Struct({ account, add_on: Schema.String, spreadsheet_id }),
    output: Done,
    line: (input) =>
      approvalLine(
        line`Install the add-on ${exact(input.add_on)} in the Google Sheet with the id ${exact(input.spreadsheet_id)}: its maker may then reach what is in it`,
        { account: input.account }
      ),
    onBehalf: "sends",
    refuses:
      "Google's APIs do not install Workspace Marketplace add-ons for a person.",
  });
