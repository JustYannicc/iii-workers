// What a change of a spreadsheet looks at first: its title and tabs as they are now, which a call the
// person approved is held to.
import { Effect } from "effect";
import { heldTo } from "google-suite/asking";

import type { Tab } from "./contracts/shared.ts";
import {
  aboutOf,
  Spreadsheet,
  SPREADSHEET_FIELDS,
} from "./google-spreadsheet.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

type Account = string | undefined;

/** What a spreadsheet is, without its cells. */
export const fetchSpreadsheet = (account: Account, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { spreadsheetId: id },
      path: SPREADSHEET,
      query: { fields: SPREADSHEET_FIELDS, includeGridData: false },
    })
    .pipe(service.as(Spreadsheet));

/** The spreadsheet, once it is called what the person read. */
export const theSpreadsheetNow = Effect.fnUntraced(function* theSpreadsheetNow(
  account: Account,
  id: string,
  title: string
) {
  const about = aboutOf(yield* fetchSpreadsheet(account, id));
  yield* heldTo("the spreadsheet's title", about.title === title);
  return about;
});

/** Holds a tab of a spreadsheet to the title the person read. */
export const theTabNow = (
  tabs: readonly Tab[],
  sheetId: number,
  title: string
) =>
  heldTo(
    "the tab's title",
    tabs.find((tab) => tab.sheet_id === sheetId)?.title === title
  );
