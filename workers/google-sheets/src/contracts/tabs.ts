// A spreadsheet's tabs, which Google calls sheets: the common changes as named functions, each
// one batchUpdate request, and a copy within the spreadsheet or into another.
import { Schema } from "effect";
import { asking, change } from "google-suite/asking";
import { approvalLine, exact, line } from "person-approval/line";

import {
  account,
  edited_spreadsheet_id,
  Failure,
  sheet_id,
  spreadsheet_id,
  spreadsheet_title,
  Tab,
  Before,
} from "./shared.ts";

const title = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100)
).annotate({ description: "The tab's name, unique in the spreadsheet." });

const size = Schema.Int.check(
  Schema.isBetween({ maximum: 18_278, minimum: 1 })
);

export const addTab = change({
  title: "Add a tab",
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
    spreadsheet_id: edited_spreadsheet_id,
    title,
  }),
  output: Tab,
});

export const renameTab = change({
  title: "Rename a tab",
  description:
    "Gives a tab of a spreadsheet a new name, and answers the one it had in before.",
  error: Failure,
  id: "google-sheets::tabs::rename",
  input: Schema.Struct({
    account,
    sheet_id,
    spreadsheet_id: edited_spreadsheet_id,
    title,
  }),
  output: Schema.Struct({
    before: Schema.Struct({ title: Schema.NullOr(Schema.String) }),
    sheet_id: Schema.Int,
    title: Schema.String,
  }),
});

export const deleteTab = change({
  title: "Delete a tab",
  description:
    "Deletes a tab of a spreadsheet and everything on it. The spreadsheet's version history in Google Sheets can bring it back; this worker cannot. Google does not say that it brings back the tab's named ranges, filter views and developer metadata, so before answers them. The tab of a connected database is refused, since the connection would go with it.",
  error: Failure,
  id: "google-sheets::tabs::delete",
  input: Schema.Struct({
    account,
    sheet_id,
    spreadsheet_id: edited_spreadsheet_id,
  }),
  keeps:
    "The file's version history keeps the spreadsheet with the tab, and before answers what Google does not say comes back with it: its named ranges, filter views and developer metadata, or in missing which of them it could not give.",
  output: Schema.Struct({
    before: Before,
    sheet_id: Schema.Int,
    spreadsheet_id: Schema.String,
  }),
});

const Copied = Schema.Struct({
  destination_spreadsheet_id: Schema.String,
  tab: Tab.annotate({ description: "The new tab, in the destination." }),
});

export const copyTab = change({
  title: "Copy a tab to another spreadsheet",
  description:
    "Copies a tab, with its cells and formatting, within its spreadsheet as a new tab, named like Copy of <title>. Into another spreadsheet it is google-sheets::tabs::copy-any, which asks the person. The tab of a connected database is refused.",
  error: Failure,
  id: "google-sheets::tabs::copy",
  input: Schema.Struct({
    account,
    destination_spreadsheet_id: Schema.optionalKey(
      spreadsheet_id.annotate({
        description: "The same spreadsheet, and left out for it.",
      })
    ),
    sheet_id,
    spreadsheet_id: edited_spreadsheet_id,
  }).check(
    Schema.makeFilter(
      (input) =>
        input.destination_spreadsheet_id === undefined ||
        input.destination_spreadsheet_id === input.spreadsheet_id ||
        "into another spreadsheet, whose people then see the tab, use google-sheets::tabs::copy-any, which needs the person's approval"
    )
  ),
  output: Copied,
});

export const { contract: copyAnyTab, describe: describeCopyAnyTab } = asking({
  title: "Copy a tab to a shared spreadsheet",
  description:
    "Copies a tab, with its cells, notes and formatting, into another spreadsheet as a new tab, where everyone who can open that one sees it. The account must be able to edit the destination.",
  error: Failure,
  id: "google-sheets::tabs::copy-any",
  input: Schema.Struct({
    account,
    destination_spreadsheet_id: edited_spreadsheet_id,
    destination_title: spreadsheet_title,
    sheet_id,
    spreadsheet_id,
    spreadsheet_title,
    tab_title: Schema.NonEmptyString.annotate({
      description:
        "The tab's title as google-sheets::spreadsheets::get gives it, for the person approving the call. Another one is refused.",
    }),
  }),
  line: (input) =>
    approvalLine(
      line`Copy the tab ${exact(input.tab_title)} with everything on it from the Google Sheet ${exact(input.spreadsheet_title)} into the Google Sheet ${exact(input.destination_title)}, for everyone who can open that one`,
      { account: input.account }
    ),
  output: Copied,
});
