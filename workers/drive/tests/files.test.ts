// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Drive's answers. No engine, no connect, no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call, serve } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import { listFiles, NotText, readFile } from "../src/contracts.ts";
import { getFileLive, listFilesLive, readFileLive } from "../src/files.ts";

const functions = serve(listFilesLive, getFileLive, readFileLive);

const DOC = {
  id: "d1",
  kind: "drive#file",
  mimeType: "application/vnd.google-apps.document",
  modifiedTime: "2026-12-01T09:00:00.000Z",
  name: "Budget",
  webViewLink: "https://docs.google.com/document/d/d1/edit",
};

await test("finding files passes Drive's search and keeps the contract's fields", async () => {
  const { run, sent } = withConnect(functions, {
    body: { files: [DOC], nextPageToken: "n2" },
    status: 200,
  });
  const result = await run(
    call(listFiles, { limit: 5, query: "name contains 'budget'" })
  );
  assert.equal(sent[0]?.path, "/drive/v3/files");
  assert.equal(sent[0]?.query?.q, "name contains 'budget'");
  assert.equal(sent[0]?.query?.pageSize, "5");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    files: [
      {
        id: "d1",
        mime_type: "application/vnd.google-apps.document",
        modified_at: "2026-12-01T09:00:00.000Z",
        name: "Budget",
        web_link: "https://docs.google.com/document/d/d1/edit",
      },
    ],
    next_page_token: "n2",
  });
});

await test("a Google Doc is read by exporting it as plain text", async () => {
  const { run, sent } = withConnect(functions, (request) =>
    request.path.endsWith("/export")
      ? { body: "Rent 1200\nFood 400", status: 200 }
      : { body: DOC, status: 200 }
  );
  const result = await run(call(readFile, { id: "d1" }));
  assert.deepEqual(
    sent.map((request) => [request.path, request.query]),
    [
      [
        "/drive/v3/files/d1",
        { fields: "id,name,mimeType,modifiedTime,webViewLink" },
      ],
      ["/drive/v3/files/d1/export", { mimeType: "text/plain" }],
    ]
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    mime_type: "application/vnd.google-apps.document",
    name: "Budget",
    text: "Rent 1200\nFood 400",
    truncated: false,
  });
});

await test("a file that is not text is refused without downloading it", async () => {
  const { run, sent } = withConnect(functions, {
    body: { ...DOC, mimeType: "image/png" },
    status: 200,
  });
  const result = await run(call(readFile, { id: "d1" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotText);
  assert.equal(sent.length, 1);
});
