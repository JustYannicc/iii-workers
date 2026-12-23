// Files as bytes: what each function asks connect to send, and what it makes of the answer.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  Base64,
  downloadFile,
  downloadRevision,
  isBase64,
  NotDownloadable,
  NotOffered,
  restoreRevision,
  uploadFile,
  WholeOnly,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { served } from "./harness.ts";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz";
const DOC = {
  id: ID,
  kind: "drive#file",
  mimeType: "application/vnd.google-apps.document",
  modifiedTime: "2026-12-01T09:00:00.000Z",
  name: "Budget",
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]).toString("base64");

/** Metadata as JSON, bytes when connect is asked for base64. */
const drive =
  (file: object, bytes: string, type: string) =>
  (sent: Sent): Answer =>
    sent.answer === "base64"
      ? { body: bytes, content_type: type, status: 200 }
      : { body: file, status: 200 };

test("a file is downloaded as it is, by id or link", async () => {
  const { run, sent } = withConnect(
    served,
    drive(
      { ...DOC, mimeType: "image/png", name: "plant.png" },
      PNG,
      "image/png"
    ),
    { service: service.service }
  );
  const got = await run(
    call(downloadFile, { id: `https://drive.google.com/file/d/${ID}/view` })
  );
  assert.ok(got._tag === "Success");
  assert.deepEqual(got.success, {
    base64: PNG,
    id: ID,
    mime_type: "image/png",
    name: "plant.png",
    size: 6,
  });
  assert.equal(sent[1]?.answer, "base64");
  assert.deepEqual(sent[1]?.query, { alt: "media", supportsAllDrives: "true" });
});

test("a Google file is exported: a Doc as PDF or Word, a Sheet as Excel unless asked", async () => {
  for (const [file, as, mime] of [
    [DOC, undefined, "application/pdf"],
    [
      DOC,
      "office",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    [
      { ...DOC, mimeType: "application/vnd.google-apps.spreadsheet" },
      undefined,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
  ] as const) {
    const { run, sent } = withConnect(served, drive(file, "JVBERi0=", mime), {
      service: service.service,
    });
    // oxlint-disable-next-line no-await-in-loop -- one stand-in at a time.
    const got = await run(
      call(downloadFile, { id: ID, ...(as === undefined ? {} : { as }) })
    );
    assert.ok(got._tag === "Success");
    assert.equal(got.success.mime_type, mime);
    assert.equal(sent[1]?.path, `/drive/v3/files/${ID}/export`);
    assert.deepEqual(sent[1]?.query, { mimeType: mime });
  }
});

test("a form or a folder has nothing to download, and nothing is fetched", async () => {
  const { run, sent } = withConnect(
    served,
    {
      body: { ...DOC, mimeType: "application/vnd.google-apps.form" },
      status: 200,
    },
    { service: service.service }
  );
  const result = await run(call(downloadFile, { id: ID }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotDownloadable
  );
  assert.equal(sent.length, 1);
});

test("an upload is one multipart request: metadata, then the bytes", async () => {
  const { run, sent } = withConnect(
    served,
    {
      body: { ...DOC, id: "new1", mimeType: "image/png", name: "plant.png" },
      status: 200,
    },
    { service: service.service }
  );
  const result = await run(
    call(uploadFile, {
      base64: PNG,
      content_type: "image/png",
      description: "Monstera",
      name: "plant.png",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, "new1");
  const [request] = sent;
  assert.equal(request?.method, "POST");
  assert.equal(request?.path, "/upload/drive/v3/files");
  assert.equal(request?.query?.uploadType, "multipart");
  assert.equal(request?.body, undefined);
  const boundary = /boundary=(?<b>\S+)$/u.exec(request?.content_type ?? "")
    ?.groups?.b;
  assert.ok(boundary !== undefined);
  const raw = Buffer.from(request?.body_base64 ?? "", "base64");
  const text = raw.toString("latin1");
  assert.match(text, /\{"description":"Monstera","name":"plant\.png"\}/u);
  assert.match(text, /Content-Type: image\/png/u);
  assert.ok(raw.includes(Buffer.from(PNG, "base64")));
  assert.ok(text.endsWith(`--${boundary}--`));
});

test("a new version replaces a file's bytes, and a Google conversion is asked by type", async () => {
  const { run, sent } = withConnect(
    served,
    { body: DOC, status: 200 },
    { service: service.service }
  );
  await run(
    call(uploadFile, {
      base64: PNG,
      content_type: "application/msword",
      convert_to: "document",
      replace_id: ID,
    })
  );
  assert.equal(sent[0]?.method, "PATCH");
  assert.equal(sent[0]?.path, `/upload/drive/v3/files/${ID}`);
  const text = Buffer.from(sent[0]?.body_base64 ?? "", "base64").toString(
    "latin1"
  );
  assert.match(text, /"mimeType":"application\/vnd\.google-apps\.document"/u);
});

test("a new file needs a name", async () => {
  const { run, sent } = withConnect(
    served,
    { body: DOC, status: 200 },
    { service: service.service }
  );
  const result = await run(
    call(uploadFile, { base64: PNG, content_type: "image/png" })
  );
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

const TEXT = { ...DOC, mimeType: "text/plain", name: "notes.txt" };
const versioned = (sent: Sent): Answer => {
  if (sent.answer === "base64") {
    return { body: "b2xk", content_type: "text/plain", status: 200 };
  }
  return sent.path.includes("/revisions/")
    ? { body: { id: "r1", mimeType: "text/plain" }, status: 200 }
    : { body: TEXT, status: 200 };
};

test("an earlier version is downloaded as it was", async () => {
  const { run, sent } = withConnect(served, versioned, {
    service: service.service,
  });
  const got = await run(call(downloadRevision, { file_id: ID, id: "r1" }));
  assert.ok(got._tag === "Success");
  assert.deepEqual(got.success, {
    base64: "b2xk",
    id: "r1",
    mime_type: "text/plain",
    name: "notes.txt",
    size: 3,
  });
  assert.equal(sent[2]?.path, `/drive/v3/files/${ID}/revisions/r1`);
  assert.deepEqual(sent[2]?.query, { alt: "media" });
});

test("restoring a version uploads its bytes as the newest", async () => {
  const { run, sent } = withConnect(served, versioned, {
    service: service.service,
  });
  const got = await run(call(restoreRevision, { file_id: ID, id: "r1" }));
  assert.ok(got._tag === "Success");
  const upload = sent.at(-1);
  assert.equal(upload?.method, "PATCH");
  assert.equal(upload?.path, `/upload/drive/v3/files/${ID}`);
  assert.equal(upload?.query?.uploadType, "media");
  assert.equal(upload?.body_base64, "b2xk");
  assert.equal(upload?.content_type, "text/plain");
});

test("a Google file's version cannot be restored through the API, and says the route", async () => {
  const { run, sent } = withConnect(
    served,
    { body: DOC, status: 200 },
    { service: service.service }
  );
  const result = await run(call(restoreRevision, { file_id: ID, id: "r1" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.route, /browser/u);
  assert.equal(sent.length, 1);
});

test("an upload refuses what would break it before anything is sent", async () => {
  const { run, sent } = withConnect(
    served,
    { body: DOC, status: 200 },
    { service: service.service }
  );
  for (const input of [
    { base64: PNG, content_type: "image/png", parent_id: "f1", replace_id: ID },
    { base64: PNG, content_type: "image/png\r\nX: y", name: "a.png" },
    { base64: PNG, content_type: "", name: "a.png" },
    { base64: "abcde", content_type: "image/png", name: "a.png" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in, in order.
    const result = await run(call(uploadFile, input));
    assert.equal(result._tag, "Failure", JSON.stringify(input));
  }
  assert.equal(sent.length, 0);
});

test("a file of several megabytes downloads, its base64 checked without running out of stack", async () => {
  const big = Buffer.alloc(6 * 1024 * 1024, 5).toString("base64");
  const { run } = withConnect(
    served,
    drive(
      { ...DOC, mimeType: "video/mp4", name: "clip.mp4" },
      big,
      "video/mp4"
    ),
    { service: service.service }
  );
  const got = await run(call(downloadFile, { id: ID }));
  assert.ok(got._tag === "Success", JSON.stringify(got).slice(0, 300));
  assert.equal(got.success.size, 6 * 1024 * 1024);
});

test("base64 is whole groups of four with padding only at the end", () => {
  for (const good of ["", "QUJD", "QUI=", "QQ==", "aGVsbG8gd29ybGQ="]) {
    assert.equal(isBase64(good), true, good);
  }
  for (const bad of [
    "abc",
    "ab=c",
    "====",
    "a===",
    "abcd==",
    "QUJD\n",
    "QU-D",
  ]) {
    assert.equal(isBase64(bad), false, bad);
  }
});

test("what agents read of base64 keeps its pattern and its description", () => {
  assert.deepEqual(Schema.toJsonSchemaDocument(Base64).schema, {
    description: "Bytes, base64-encoded.",
    pattern: "^[A-Za-z0-9+/]*={0,2}$",
    type: "string",
  });
});

const ZIP = { ...DOC, mimeType: "application/zip", name: "archive.zip" };
const TEN = Buffer.from("0123456789");

/** Metadata as JSON; for bytes, a 206 holding the part asked for, as Drive answers a range. */
const ranged = (sent: Sent): Answer => {
  if (sent.answer !== "base64") {
    return { body: ZIP, status: 200 };
  }
  const asked = /^bytes=(?<first>\d+)-(?<last>\d+)$/u.exec(
    sent.headers?.range ?? ""
  )?.groups;
  const from = Number(asked?.first);
  const to = Math.min(Number(asked?.last), TEN.length - 1);
  return {
    body: TEN.subarray(from, to + 1).toString("base64"),
    content_type: "application/zip",
    headers: { "Content-Range": `bytes ${from}-${to}/${TEN.length}` },
    status: 206,
  };
};

test("a range reads only those bytes, and says where they are in the file", async () => {
  const { run, sent } = withConnect(served, ranged, {
    service: service.service,
  });
  const got = await run(
    call(downloadFile, { id: ID, range: { length: 4, offset: 3 } })
  );
  assert.ok(got._tag === "Success", JSON.stringify(got));
  assert.deepEqual(got.success, {
    base64: Buffer.from("3456").toString("base64"),
    id: ID,
    mime_type: "application/zip",
    name: "archive.zip",
    part: { offset: 3, total: 10 },
    size: 4,
  });
  assert.deepEqual(sent[1]?.headers, { range: "bytes=3-6" });
  // At the end, fewer come back.
  const tail = await run(
    call(downloadFile, { id: ID, range: { length: 8, offset: 6 } })
  );
  assert.ok(tail._tag === "Success");
  assert.deepEqual(tail.success.part, { offset: 6, total: 10 });
  assert.equal(tail.success.size, 4);
});

test("a whole file answered for a range is cut to the bytes asked for", async () => {
  const { run } = withConnect(
    served,
    drive(ZIP, TEN.toString("base64"), "application/zip"),
    {
      service: service.service,
    }
  );
  const got = await run(
    call(downloadFile, { id: ID, range: { length: 2, offset: 8 } })
  );
  assert.ok(got._tag === "Success");
  assert.equal(got.success.base64, Buffer.from("89").toString("base64"));
  assert.deepEqual(got.success.part, { offset: 8, total: 10 });
});

/** A part that starts at 4 whatever was asked. */
const shifted = (sent: Sent): Answer =>
  sent.answer === "base64"
    ? {
        body: Buffer.from("4567").toString("base64"),
        headers: { "Content-Range": "bytes 4-7/10" },
        status: 206,
      }
    : { body: ZIP, status: 200 };

test("a part that is not the one asked for is refused, and a Google file is never read in parts", async () => {
  const wrong = await withConnect(served, shifted, {
    service: service.service,
  }).run(call(downloadFile, { id: ID, range: { length: 4, offset: 3 } }));
  assert.ok(
    wrong._tag === "Failure" && wrong.failure._tag === "UnexpectedAnswer"
  );
  const { run, sent } = withConnect(served, drive(DOC, "", "application/pdf"), {
    service: service.service,
  });
  const doc = await run(
    call(downloadFile, { id: ID, range: { length: 4, offset: 0 } })
  );
  assert.ok(doc._tag === "Failure" && doc.failure instanceof WholeOnly);
  assert.equal(sent.length, 1, "only the metadata, no export");
});
