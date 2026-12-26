import assert from "node:assert/strict";

import { Result, Schema } from "effect";
import { test } from "vitest";

import { put } from "../src/contracts.ts";

const take = Schema.decodeUnknownResult(put.input);

const attachment = { attachment: "a_1" };
const screenshot = { screenshot: { tab: "b7" } };
const download = { download: { guid: "0f8e-1", tab: "b7" } };

test.each([attachment, screenshot, download])("%j is taken", (from) => {
  assert.deepEqual(Result.getOrThrow(take({ from })), { from });
});

test.each([
  ["beside from", { from: attachment, tab: "b7" }, "tab"],
  ["beside an attachment", { from: { ...attachment, name: "x" } }, "from.name"],
  [
    "in a screenshot",
    { from: { screenshot: { full_page: true, tab: "b7" } } },
    "from.screenshot.full_page",
  ],
  [
    "in a download",
    { from: { download: { ...download.download, url: "x" } } },
    "from.download.url",
  ],
])(
  "a field it does not take is refused %s, by its path",
  (_where, call, path) => {
    const taken = take(call);
    assert.ok(Result.isFailure(taken));
    assert.ok(
      String(taken.failure).includes(`it takes no field ${path}`),
      String(taken.failure)
    );
  }
);

test("a call that names two files is refused", () => {
  assert.ok(Result.isFailure(take({ from: { ...attachment, ...screenshot } })));
});
