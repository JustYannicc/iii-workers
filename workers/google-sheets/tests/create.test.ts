// Making a spreadsheet: google-drive's create makes the file, standing in here, so that only the account
// can open it; this worker's own API then reads it and gives it the tabs, locale and time zone asked for.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { UnexpectedAnswer } from "connect/service";
import { withConnect } from "connect/testing";
import type {
  Answer,
  ConnectFailure,
  Sent,
  StandInOptions,
} from "connect/testing";
import { Effect, Layer } from "effect";
import { createFile } from "google-drive/contracts";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";

import { createSpreadsheet } from "../src/contracts.ts";
import { functions } from "./harness.ts";

/** What google-drive::files::create answers for the file it made. */
const made = (id: string, name: string) => ({
  created_at: "2026-12-24T09:00:00Z",
  description: null,
  drive_id: null,
  editors_can_share: true,
  folder_color: null,
  id,
  locked: false,
  mime_type: "application/vnd.google-apps.spreadsheet",
  modified_at: "2026-12-24T09:00:00Z",
  name,
  owned_by_me: true,
  parents: ["root"],
  shared: false,
  shortcut_to: null,
  size: null,
  starred: false,
  trashed: false,
  viewed_at: null,
  viewers_can_copy: true,
  web_link: `https://docs.google.com/spreadsheets/d/${id}/edit?usp=drivesdk`,
});

/** The spreadsheet as Google answers it, with these tabs. */
const spreadsheet = (...titles: string[]) => ({
  properties: { locale: "de_DE", timeZone: "Etc/GMT", title: "Plan" },
  sheets: titles.map((title, index) => ({
    properties: { index, sheetId: index, title },
  })),
  spreadsheetId: "1New1",
  spreadsheetUrl: "https://docs.google.com/spreadsheets/d/1New1/edit",
});

/** Google answering the read with one tab of this title, and the batch with these. */
const google =
  (blank: string, ...after: string[]) =>
  ({ method }: Sent): Answer => ({
    body:
      method === "GET"
        ? spreadsheet(blank)
        : {
            replies: [],
            spreadsheetId: "1New1",
            updatedSpreadsheet: spreadsheet(...after),
          },
    status: 200,
  });

/** The worker beside google-drive's create, with what Drive was asked to make. */
const making = (
  answer: Answer | ConnectFailure | ((sent: Sent) => Answer) = google("Sheet1"),
  options: StandInOptions = {}
) => {
  const asked: (typeof createFile.input.Type)[] = [];
  const drive = serve(
    implement(createFile, (input) =>
      Effect.sync(() => {
        asked.push(input);
        return made("1New1", input.name);
      })
    )
  );
  return {
    asked,
    ...withConnect(Layer.mergeAll(functions(), drive), answer, options),
  };
};

const titles = (tabs: readonly { readonly title: string }[]) =>
  tabs.map(({ title }) => title);

test("a spreadsheet is made by Drive, in the account Sheets would use, then set up in one batch", async () => {
  const { asked, run, sent } = making(google("Tabelle1", "Tasks", "Done"));
  const result = await run(
    call(createSpreadsheet, {
      locale: "de_DE",
      tabs: ["Tasks", "Done"],
      time_zone: "America/Chicago",
      title: "Plan",
    })
  );
  assert.deepEqual(asked, [
    { account: "work", name: "Plan", type: "spreadsheet" },
  ]);
  assert.deepEqual(
    sent.map(({ account, method, path }) => ({ account, method, path })),
    [
      { account: "work", method: "GET", path: "/v4/spreadsheets/1New1" },
      {
        account: "work",
        method: "POST",
        path: "/v4/spreadsheets/1New1:batchUpdate",
      },
    ]
  );
  assert.deepEqual(sent[1]?.body, {
    includeSpreadsheetInResponse: true,
    requests: [
      {
        updateSpreadsheetProperties: {
          fields: "locale,timeZone",
          properties: { locale: "de_DE", timeZone: "America/Chicago" },
        },
      },
      {
        updateSheetProperties: {
          fields: "title",
          properties: { sheetId: 0, title: "Tasks" },
        },
      },
      { addSheet: { properties: { title: "Done" } } },
    ],
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.spreadsheet_id, "1New1");
  assert.deepEqual(titles(result.success.tabs), ["Tasks", "Done"]);
});

test("without tabs its one tab is Sheet1, whatever Drive called it", async () => {
  const same = making();
  const kept = await same.run(call(createSpreadsheet, { title: "Plan" }));
  assert.equal(same.sent.length, 1);
  assert.ok(kept._tag === "Success");
  assert.deepEqual(titles(kept.success.tabs), ["Sheet1"]);
  const other = making(google("Tabelle1", "Sheet1"));
  const renamed = await other.run(call(createSpreadsheet, { title: "Plan" }));
  assert.equal(other.sent.length, 2);
  assert.ok(renamed._tag === "Success");
  assert.deepEqual(titles(renamed.success.tabs), ["Sheet1"]);
});

test("a spreadsheet that cannot be set up is named, so it is not made twice", async () => {
  const { run } = making(({ method }) =>
    method === "GET"
      ? { body: spreadsheet("Sheet1"), status: 200 }
      : { body: {}, status: 400 }
  );
  const result = await run(
    call(createSpreadsheet, { locale: "nowhere", title: "Plan" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
  assert.match(
    result.failure.reason,
    /was made \(1New1\), but Google refused the tabs, locale or time zone given \(HTTP 400\)/u
  );
});

test.each([[["A", "A"]], [["Tasks", "tasks"]]])(
  "two tabs of one title are refused before anything is made: %s",
  async (tabs) => {
    const { asked, run } = making();
    const result = await run(call(createSpreadsheet, { tabs, title: "Plan" }));
    assert.equal(result._tag, "Failure");
    assert.deepEqual(asked, []);
  }
);

test("without Drive turned on, it says so with the link that turns it on, and makes nothing", async () => {
  const drive = serve(
    implement(createFile, ({ account = "none" }) =>
      Effect.fail(
        new SignInRequired({
          account,
          reason: "Google Drive is not turned on for this account yet.",
          service: "Google Drive",
          sign_in_url:
            "https://engine.example.com/connect/start?service=google-drive",
        })
      )
    )
  );
  const { run, sent } = withConnect(Layer.mergeAll(functions(), drive), {
    body: {},
    status: 200,
  });
  const result = await run(call(createSpreadsheet, { title: "Plan" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(
    result.failure.reason,
    "Google Drive is not turned on for this account yet."
  );
  assert.match(result.failure.sign_in_url, /service=google-drive$/u);
  assert.deepEqual(sent, []);
});

test("without Google Sheets turned on, no file is made that it could not open", async () => {
  const { asked, run, sent } = making(
    new SignInRequired({
      account: "work",
      reason: "Google Sheets is not turned on for this account yet.",
      service: "google",
      sign_in_url:
        "https://engine.example.com/connect/start?service=google-sheets&account=work",
    }),
    { account: { services: ["google-drive"] } }
  );
  const result = await run(call(createSpreadsheet, { title: "Plan" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.match(
    result.failure.sign_in_url,
    /service=google-sheets&account=work$/u
  );
  assert.deepEqual(asked, []);
  assert.equal(sent.length, 1);
});

test("with google-drive not running, it says that and makes nothing", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const result = await run(call(createSpreadsheet, { title: "Plan" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceUnavailable"
  );
  assert.deepEqual(sent, []);
});
