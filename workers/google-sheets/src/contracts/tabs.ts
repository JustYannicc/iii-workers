// A spreadsheet's tabs, which Google calls sheets: the common changes as named functions, each
// one batchUpdate request, and a copy into another spreadsheet.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, sheet_id, spreadsheet_id, Tab } from "./shared.ts";

const title = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100)
).annotate({ description: "The tab's name, unique in the spreadsheet." });

const size = Schema.Int.check(
  Schema.isBetween({ maximum: 18_278, minimum: 1 })
);

export const addTab = defineFunction({
  ...writes,
  description:
    "Adds a tab to a spreadsheet: last unless index says where, 1000 rows by 26 columns unless given.",
  error: Failure,
  id: "google-sheets::tabs::add",
  input: Schema.Struct({
    account,
    columns: Schema.optionalKey(size),
    index: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "Its place, the first tab 0.",
      })
    ),
    rows: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 10_000_000, minimum: 1 }))
    ),
    spreadsheet_id,
    title,
  }),
  output: Tab,
});

export const renameTab = defineFunction({
  ...writes,
  description: "Gives a tab of a spreadsheet a new name.",
  error: Failure,
  id: "google-sheets::tabs::rename",
  input: Schema.Struct({ account, sheet_id, spreadsheet_id, title }),
  output: Schema.Struct({ sheet_id: Schema.Int, title: Schema.String }),
});

export const deleteTab = defineFunction({
  ...writes,
  description:
    "Deletes a tab of a spreadsheet and everything on it. The spreadsheet's version history in Google Sheets can bring it back; this worker cannot.",
  error: Failure,
  id: "google-sheets::tabs::delete",
  input: Schema.Struct({ account, sheet_id, spreadsheet_id }),
  output: Schema.Struct({
    sheet_id: Schema.Int,
    spreadsheet_id: Schema.String,
  }),
});

export const copyTab = defineFunction({
  ...writes,
  description:
    "Copies a tab, with its cells and formatting, into another spreadsheet (or the same one) as a new tab, named like Copy of <title>. The account must be able to edit the destination.",
  error: Failure,
  id: "google-sheets::tabs::copy",
  input: Schema.Struct({
    account,
    destination_spreadsheet_id: spreadsheet_id,
    sheet_id,
    spreadsheet_id,
  }),
  output: Schema.Struct({
    destination_spreadsheet_id: Schema.String,
    tab: Tab.annotate({ description: "The new tab, in the destination." }),
  }),
});
