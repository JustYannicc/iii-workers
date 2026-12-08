// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Drive's answers. No engine, no connect, no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call, serve } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  downloadFile,
  listFiles,
  NotDownloadable,
  NotText,
  readFile,
} from "../src/contracts.ts";
import {
  downloadFileLive,
  getFileLive,
  listFilesLive,
  readFileLive,
} from "../src/files.ts";

const functions = serve(
  listFilesLive,
  getFileLive,
  readFileLive,
  downloadFileLive
);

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

await test("a file is downloaded as it is; a Google Doc as PDF", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]).toString("base64");
  const image = withConnect(functions, (request) =>
    request.answer === "base64"
      ? { body: png, content_type: "image/png", status: 200 }
      : {
          body: { ...DOC, mimeType: "image/png", name: "plant.png" },
          status: 200,
        }
  );
  const got = await image.run(call(downloadFile, { id: "d1" }));
  assert.ok(got._tag === "Success");
  assert.deepEqual(got.success, {
    base64: png,
    mime_type: "image/png",
    name: "plant.png",
  });
  assert.deepEqual(image.sent[1]?.query, { alt: "media" });

  const doc = withConnect(functions, (request) =>
    request.answer === "base64"
      ? { body: "JVBERi0=", content_type: "application/pdf", status: 200 }
      : { body: DOC, status: 200 }
  );
  const exported = await doc.run(call(downloadFile, { id: "d1" }));
  assert.ok(exported._tag === "Success");
  assert.equal(exported.success.mime_type, "application/pdf");
  assert.equal(doc.sent[1]?.path, "/drive/v3/files/d1/export");
});

await test("a form or a folder has nothing to download", async () => {
  const { run, sent } = withConnect(functions, {
    body: { ...DOC, mimeType: "application/vnd.google-apps.form" },
    status: 200,
  });
  const result = await run(call(downloadFile, { id: "d1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotDownloadable
  );
  assert.equal(sent.length, 1);
});
