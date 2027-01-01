// Limits that cannot be handled by moving on to Drive's next page.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { searchFiles, ServiceRefused } from "../src/contracts.ts";
import { searchFilesLive } from "../src/search.ts";

const longFile = (id: string, length: number) => ({
  id,
  mimeType: "text/plain",
  modifiedTime: "2026-11-03T12:00:00Z",
  name: "x".repeat(length),
});

test("a changed page cannot silently skip files when read again", async () => {
  const files = [longFile("a", 41_000), longFile("b", 41_000)];
  const { run } = withConnect(serve(searchFilesLive), () => ({
    body: { files },
    status: 200,
  }));
  const first = await run(call(searchFiles, { account: "work" }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.files.length, 1);
  const [page] = first.success.next_pages;
  assert.ok(page);
  files.reverse();
  const next = await run(call(searchFiles, page));
  assert.ok(next._tag === "Failure" && next.failure instanceof ServiceRefused);
  assert.match(next.failure.message, /changed/u);
});

test("one oversized file can still be opened and does not block the next file", async () => {
  const { run } = withConnect(serve(searchFilesLive), {
    body: { files: [longFile("a", 80_000), longFile("b", 5)] },
    status: 200,
  });
  const result = await run(call(searchFiles, { account: "work" }));
  assert.ok(result._tag === "Success");
  assert.ok(Buffer.byteLength(JSON.stringify(result.success)) < 80_000);
  assert.deepEqual(result.success.oversized_file, { account: "work", id: "a" });
  const [page] = result.success.next_pages;
  assert.ok(page);
  const next = await run(call(searchFiles, page));
  assert.ok(next._tag === "Success");
  assert.deepEqual(
    next.success.files.map(({ id }) => id),
    ["b"]
  );
  assert.deepEqual(next.success.next_pages, []);
});

test("an oversized token alone cannot leave an unreadable answer", async () => {
  const { run } = withConnect(serve(searchFilesLive), {
    body: { files: [], nextPageToken: "x".repeat(80_000) },
    status: 200,
  });
  const result = await run(call(searchFiles, { account: "work" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 413);
});
