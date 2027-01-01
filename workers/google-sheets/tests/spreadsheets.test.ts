// google-sheets::spreadsheets::* on a test worker: what a spreadsheet is, and the read that asks every
// account, with connect's request and account list standing in.
import assert from "node:assert/strict";

import { getAccount, listAccounts, request } from "connect/contracts";
import type { Account } from "connect/contracts";
import { asSent, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  getSpreadsheet,
  readSpreadsheet,
  ServiceRefused,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

const SPREADSHEET = {
  namedRanges: [
    {
      name: "Totals",
      namedRangeId: "nr1",
      range: { endRowIndex: 3, sheetId: 7, startRowIndex: 1 },
    },
  ],
  properties: { locale: "en_US", timeZone: "America/Chicago", title: "Budget" },
  sheets: [
    {
      // Google leaves out sheetId and index when they are 0.
      properties: {
        gridProperties: { columnCount: 26, rowCount: 1000 },
        sheetType: "GRID",
        title: "Sheet1",
      },
    },
    {
      properties: {
        gridProperties: { columnCount: 5, rowCount: 20 },
        hidden: true,
        index: 1,
        sheetId: 7,
        sheetType: "GRID",
        title: "Hidden tab",
      },
    },
  ],
  spreadsheetId: ID,
  spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
};

const TABS = [
  {
    columns: 26,
    hidden: false,
    index: 0,
    rows: 1000,
    sheet_id: 0,
    title: "Sheet1",
    type: "GRID",
  },
  {
    columns: 5,
    hidden: true,
    index: 1,
    rows: 20,
    sheet_id: 7,
    title: "Hidden tab",
    type: "GRID",
  },
];

test("a spreadsheet is asked for without its cells and answered with its tabs and named ranges", async () => {
  const { run, sent } = withConnect(functions(), {
    body: SPREADSHEET,
    status: 200,
  });
  const result = await run(call(getSpreadsheet, { spreadsheet_id: ID }));
  assert.equal(sent[0]?.path, `/v4/spreadsheets/${ID}`);
  assert.equal(sent[0]?.query?.includeGridData, "false");
  assert.match(sent[0]?.query?.fields ?? "", /^spreadsheetId,/u);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    locale: "en_US",
    named_ranges: [{ id: "nr1", name: "Totals", sheet_id: 7 }],
    spreadsheet_id: ID,
    tabs: TABS,
    time_zone: "America/Chicago",
    title: "Budget",
    url: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
  });
});

const account = (name: string): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services: ["gmail", "google-sheets"],
  sign_in_url: `https://engine.example.com/connect/start?service=google-sheets&account=${name}`,
  status: "connected",
});

const VALUES: Answer = {
  body: {
    majorDimension: "ROWS",
    range: "Sheet1!A1:B10",
    values: [["secret cell", 1]],
  },
  status: 200,
};

// Google, where the accounts in `open` can open the spreadsheet and the others get its 404.
const google =
  (open: readonly string[], values: Answer = VALUES) =>
  (sent: Sent): Answer => {
    if (!open.includes(sent.account ?? "")) {
      return {
        body: {
          error: { code: 404, message: "Requested entity was not found." },
        },
        status: 404,
      };
    }
    return sent.path.includes("/values/")
      ? values
      : { body: SPREADSHEET, status: 200 };
  };

// read without an account, with connect listing personal and work (Sheets on) and photos (off).
const fanOut = async (answer: (sent: Sent) => Answer, range?: string) => {
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const connect = serve(
    implement(getAccount, (given) =>
      Effect.succeed(account(given.account ?? "personal"))
    ),
    implement(request, (given) =>
      Effect.sync(() => {
        const input = asSent(given);
        sent.push(input);
        return { account: input.account ?? "personal", ...answer(input) };
      })
    ),
    implement(listAccounts, (given) =>
      Effect.succeed({
        accounts: [
          account("personal"),
          account("work"),
          { ...account("photos"), services: ["photos"] },
        ].filter(
          (each) =>
            given.service === undefined || each.service === given.service
        ),
      })
    )
  );
  const layer = Layer.mergeAll(functions(), connect).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(
      call(readSpreadsheet, {
        spreadsheet_id: ID,
        ...(range === undefined ? {} : { range }),
      })
    ).pipe(Effect.provide(layer))
  );
  const event = async () => {
    await Effect.runPromise(
      waitFor("the read's wide event", () =>
        events.some(
          (each) => each.action === "google-sheets::spreadsheets::read"
        )
      )
    );
    return events.find(
      (each) => each.action === "google-sheets::spreadsheets::read"
    );
  };
  return { event, result, sent };
};

const valuesAsked = (sent: readonly Sent[]) =>
  sent.filter((each) => each.path.includes("/values/"));

test("without an account, read finds the accounts that can open the spreadsheet and lists the others", async () => {
  const { event, result, sent } = await fanOut(
    google(["work"]),
    "Sheet1!A1:B10"
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.spreadsheet, {
    account: "work",
    accounts: ["work"],
    tabs: TABS,
    title: "Budget",
    values: {
      major_dimension: "ROWS",
      range: "Sheet1!A1:B10",
      rest_range: null,
      rows: [["secret cell", 1]],
      truncated: false,
    },
  });
  assert.deepEqual(
    result.success.missed.map((each) => each.account),
    ["personal"]
  );
  assert.match(result.success.missed[0]?.reason ?? "", /HTTP 404/u);
  assert.ok(!sent.some((each) => each.account === "photos"));
  assert.deepEqual(
    valuesAsked(sent).map((each) => each.account),
    ["work"]
  );

  // The read's wide event has the id and counts, and no title, tab name or cell.
  const written = await event();
  assert.equal(written?.spreadsheet_id, ID);
  assert.deepEqual(written?.cells, {
    returned: 2,
    total: 2,
    truncated: false,
  });
  for (const word of ["secret cell", "Budget", "Sheet1", "Hidden tab"]) {
    assert.ok(!JSON.stringify(written).includes(word), `${word} on the event`);
  }
});

test("a spreadsheet every account can open is read once, as the first of them", async () => {
  const { result, sent } = await fanOut(
    google(["personal", "work"]),
    "Sheet1!A1:B10"
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.spreadsheet?.account, "personal");
  assert.deepEqual(result.success.spreadsheet?.accounts, ["personal", "work"]);
  assert.deepEqual(result.success.missed, []);
  assert.deepEqual(
    valuesAsked(sent).map((each) => each.account),
    ["personal"]
  );
});

test("a range Google cannot read is the caller's failure, not an account missed", async () => {
  const { result } = await fanOut(
    google(["work"], {
      body: {
        error: { code: 400, message: "Unable to parse range: Nope!A1" },
      },
      status: 400,
    }),
    "Nope!A1"
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.match(result.failure.message, /HTTP 400/u);
});

test("a named account is the only one asked, and no range means no values", async () => {
  const { run, sent } = withConnect(functions(), {
    body: SPREADSHEET,
    status: 200,
  });
  const result = await run(
    call(readSpreadsheet, { account: "work", spreadsheet_id: ID })
  );
  assert.equal(sent.length, 1);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    missed: [],
    spreadsheet: {
      account: "work",
      accounts: ["work"],
      tabs: TABS,
      title: "Budget",
      values: null,
    },
  });
});
