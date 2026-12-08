// A spreadsheet as a Drive file: until its route is built, each function fails with NotOffered
// naming it, and sends nothing; inputs Google would refuse are refused first.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  addComment,
  copySpreadsheet,
  emailSpreadsheet,
  importSpreadsheet,
  insertFileChip,
  listComments,
  listVersions,
  moveSpreadsheet,
  NotOffered,
  shareSpreadsheet,
  trashSpreadsheet,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

await test("every Drive-side function refuses with its route, and sends nothing", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = [
    await run(call(copySpreadsheet, { spreadsheet_id: ID })),
    await run(
      call(shareSpreadsheet, {
        role: "commenter",
        spreadsheet_id: ID,
        with: { group: "team@example.com" },
      })
    ),
    await run(
      call(moveSpreadsheet, { folder_id: "folder-1", spreadsheet_id: ID })
    ),
    await run(call(trashSpreadsheet, { spreadsheet_id: ID })),
    await run(
      call(importSpreadsheet, {
        base64: "YSxi",
        content_type: "text/csv",
        into: { mode: "new-tab", spreadsheet_id: ID },
      })
    ),
    await run(
      call(emailSpreadsheet, {
        format: "pdf",
        mode: "attachment",
        spreadsheet_id: ID,
        subject: "Plan",
        to: ["ada@example.com"],
      })
    ),
    await run(call(listVersions, { spreadsheet_id: ID })),
    await run(call(listComments, { spreadsheet_id: ID })),
    await run(
      call(addComment, {
        action: { new: { cell: "Sheet1!B4", text: "Check this" } },
        spreadsheet_id: ID,
      })
    ),
    await run(
      call(insertFileChip, {
        cell: "Sheet1!C2",
        file_url: "https://drive.google.com/file/d/abc/view",
        spreadsheet_id: ID,
      })
    ),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      JSON.stringify(result)
    );
    assert.notEqual(result.failure.route, "");
  }
  assert.equal(sent.length, 0);
});

await test("inputs that name two things, or leave out what a mode needs, are refused as invalid", async () => {
  const { run } = withConnect(functions(), { body: {}, status: 200 });
  const results = [
    await run(
      call(shareSpreadsheet, {
        role: "reader",
        spreadsheet_id: ID,
        with: { domain: "example.com", person: "ada@example.com" },
      })
    ),
    await run(
      call(shareSpreadsheet, {
        role: "owner",
        spreadsheet_id: ID,
        with: { domain: "example.com" },
      })
    ),
    await run(
      call(emailSpreadsheet, {
        mode: "attachment",
        spreadsheet_id: ID,
        subject: "Plan",
        to: ["ada@example.com"],
      })
    ),
    await run(
      call(addComment, {
        action: { new: { text: "x" }, resolve: { comment_id: "c1" } },
        spreadsheet_id: ID,
      })
    ),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && !(result.failure instanceof NotOffered),
      JSON.stringify(result)
    );
  }
});
