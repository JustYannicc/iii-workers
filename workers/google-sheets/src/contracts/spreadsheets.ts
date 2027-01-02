// A spreadsheet as a whole: what it is, reading it from whichever account can open it, making
// one, and changing its structure with Google's batchUpdate requests.
import { Schema } from "effect";
import { Missed, reads } from "google-suite";
import { change } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { resets, resetsSaid } from "./replaces.ts";
import { GoogleRequest, requestNames } from "./requests.ts";
import {
  About,
  account,
  DataFilters,
  edited_spreadsheet_id,
  Failure,
  ReadFailure,
  Range,
  Rows,
  spreadsheet_id,
  Tab,
  Values,
  GoogleObject,
  Before,
} from "./shared.ts";

export const getSpreadsheet = defineFunction({
  title: "Show what a spreadsheet holds",
  ...reads,
  description:
    "Reads what a spreadsheet is: its title, locale, time zone, tabs with their sizes, and named ranges. Not its cells.",
  error: ReadFailure,
  id: "google-sheets::spreadsheets::get",
  input: Schema.Struct({ account, spreadsheet_id }),
  output: About,
});

export const readSpreadsheet = defineFunction({
  title: "Read a spreadsheet",
  ...reads,
  description:
    "Reads a spreadsheet: its tabs (title, sheet id, size) and, given range, the values there as shown in the sheet. Without account, finds the connected Google accounts that can open it and reads it as the first of them.",
  error: ReadFailure,
  id: "google-sheets::spreadsheets::read",
  input: Schema.Struct({
    account,
    range: Schema.optionalKey(Range),
    spreadsheet_id,
  }),
  output: Schema.Struct({
    missed: Schema.Array(Missed).annotate({
      description:
        "Accounts that could not be asked, or cannot open the spreadsheet, and why.",
    }),
    spreadsheet: Schema.NullOr(
      Schema.Struct({
        account: Schema.String.annotate({
          description: "The account it was read as.",
        }),
        accounts: Schema.Array(Schema.String).annotate({
          description: "Every account asked that can open it.",
        }),
        tabs: Schema.Array(Tab),
        title: Schema.String,
        values: Schema.NullOr(Values).annotate({
          description: "The range's values; null when no range was given.",
        }),
      })
    ).annotate({
      description:
        "Null only when every account waits for a person to sign in again: see missed.",
    }),
  }),
});

export const getSpreadsheetByDataFilter = defineFunction({
  title: "Show selected parts of a spreadsheet",
  ...reads,
  description:
    "Reads the parts of a spreadsheet that data filters select: its title, locale, time zone and named ranges, the tabs the filters touch (not the others), and the cells each filter selects as shown in the sheet. The cell cap is shared by all of them; to read on past it, use google-sheets::values::batch-get-by-data-filter, which names the rest.",
  error: ReadFailure,
  id: "google-sheets::spreadsheets::get-by-data-filter",
  input: takesOnly(
    Schema.Struct({ account, data_filters: DataFilters, spreadsheet_id })
  ),
  output: Schema.Struct({
    ...About.fields,
    grids: Schema.Array(
      Schema.Struct({
        rows: Rows.annotate({
          description: "Formatted values, row by row, from start_row.",
        }),
        sheet_id: Schema.Int,
        start_column: Schema.Int.annotate({ description: "Counted from 0." }),
        start_row: Schema.Int.annotate({ description: "Counted from 0." }),
        truncated: Schema.Boolean.annotate({
          description:
            "The answer reached its cell or byte limit. Only whole rows were kept.",
        }),
      })
    ),
  }),
});

const GoogleObjects = Schema.Array(Schema.Record(Schema.String, Schema.Json));

export const getStructure = defineFunction({
  title: "Show how a spreadsheet is built",
  ...reads,
  description:
    "Reads how a spreadsheet is built, as Google describes it: its settings (locale, recalculation, theme, default format), named ranges, data sources and their refresh schedules, developer metadata on the whole spreadsheet, and per tab its properties (frozen rows and columns, gridlines, color, hidden), merged cells, conditional formatting, filter and filter views, protected ranges, charts, alternating colors, row and column groups, slicers, tables and developer metadata. No cell values.",
  error: ReadFailure,
  id: "google-sheets::spreadsheets::structure",
  input: Schema.Struct({ account, spreadsheet_id }),
  output: Schema.Struct({
    data_source_schedules: GoogleObjects,
    data_sources: GoogleObjects,
    developer_metadata: GoogleObjects.annotate({
      description: "Developer metadata on the whole spreadsheet.",
    }),
    named_ranges: GoogleObjects,
    properties: Schema.Record(Schema.String, Schema.Json).annotate({
      description: "Google's SpreadsheetProperties.",
    }),
    spreadsheet_id: Schema.String,
    tabs: Schema.Array(
      Schema.Struct({
        banded_ranges: GoogleObjects,
        basic_filter: Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
        charts: GoogleObjects,
        column_groups: GoogleObjects,
        conditional_formats: GoogleObjects,
        developer_metadata: GoogleObjects,
        filter_views: GoogleObjects,
        merges: GoogleObjects,
        properties: Schema.Record(Schema.String, Schema.Json).annotate({
          description: "Google's SheetProperties.",
        }),
        protected_ranges: GoogleObjects,
        row_groups: GoogleObjects,
        sheet_id: Schema.Int,
        slicers: GoogleObjects,
        tables: GoogleObjects,
        title: Schema.String,
      })
    ),
  }),
});

export const createSpreadsheet = change({
  title: "Create a spreadsheet",
  description:
    "Makes a new spreadsheet in the account's Drive, at its top level, with the tabs named (one tab, Sheet1, unless given). The google-drive worker makes it, so that only the account can open it even where an organisation has new files start open to everyone in it: without that worker it fails with ServiceUnavailable, and without Google Drive turned on for the account with SignInRequired, whose link turns it on.",
  error: Failure,
  id: "google-sheets::spreadsheets::create",
  input: Schema.Struct({
    account,
    locale: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Such as en_US or de_DE. Without it Google picks one, expected to be the account's own, which decides how numbers and dates are read and what separates a formula's arguments; the answer says which one it is.",
      })
    ),
    tabs: Schema.optionalKey(
      Schema.Array(
        Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))
      ).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(200),
        Schema.makeFilter(
          (titles: readonly string[]) =>
            // Sheets takes two titles that differ only in upper and lower case as one.
            new Set(titles.map((title) => title.toLowerCase())).size ===
              titles.length ||
            "each tab needs a title of its own, not only in upper and lower case"
        )
      )
    ),
    time_zone: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Such as America/Chicago. Without it Google picks one, expected to be the account's own; the answer says which.",
      })
    ),
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: About,
});

export const batchUpdateSpreadsheet = change({
  title: "Make several changes at once",
  description:
    "Changes a spreadsheet's structure and formatting with Google's batchUpdate requests: tabs, formats, borders, merges, rows and columns, rules, charts, named ranges, developer metadata. Applied together or not at all, in order. A request with fields changes what is named there, where * is everything; one named there without a value, or with an empty one, goes back to the default, which the call has to say in resets: give a list with all it shall hold. updateChartSpec, setBasicFilter and setDataValidation have no fields, so give the whole chart, filter or rule: what a chart or a tab's filter loses, and a rule taken off cells, the call has to say in resets too. Google says that editing a chart may also reset settings its API cannot show, such as axis label formatting; those nobody can name. A new conditional format rule takes the place of another by deleteConditionalFormatRule and addConditionalFormatRule, and the rows of updateCells fill its range. deleteDuplicates takes hidden rows too. Google does not say what becomes of the other cells' values where mergeCells makes one of several: read them first. A person can bring back an earlier version under File > Version history, which no function here can do; Google does not say that it keeps named ranges, filter views and developer metadata, so before answers those the batch changes or deletes, and those that go with a tab it deletes or change or move where it deletes rows, columns or cells. For the common tab changes, google-sheets::tabs::* are simpler.",
  error: Failure,
  id: "google-sheets::spreadsheets::batch-update",
  inputNames: requestNames,
  input: Schema.Struct({
    account,
    requests: Schema.Array(GoogleRequest).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(500)
    ),
    resets,
    spreadsheet_id: edited_spreadsheet_id,
  }).check(resetsSaid),
  output: Schema.Struct({
    before: Before,
    replies: Schema.Array(GoogleObject).annotate({
      description:
        "One per request, in order, as Google answers it, such as { addSheet: { properties } }; {} for a request with no reply. Empty when before.missing says that the answer was too large.",
    }),
    spreadsheet_id: Schema.String,
  }),
});
