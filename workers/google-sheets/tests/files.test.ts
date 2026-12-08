// A spreadsheet as a Drive file: until google-drive's route is built, each function fails with
// NotOffered naming the Drive call, and sends nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  addComment,
  listVersions,
  NotOffered,
  shareSpreadsheet,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

await test("sharing, versions and comments refuse with google-drive's route, and send nothing", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = [
    await run(
      call(shareSpreadsheet, {
        role: "commenter",
        spreadsheet_id: ID,
        with: { email: "ada@example.com" },
      })
    ),
    await run(call(listVersions, { spreadsheet_id: ID })),
    await run(
      call(addComment, {
        cell: "Sheet1!B4",
        spreadsheet_id: ID,
        text: "Check this",
      })
    ),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.match(result.failure.route, /^google-drive/u);
  }
  assert.equal(sent.length, 0);
});
