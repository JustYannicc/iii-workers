// With payloads on, a typed failure is still only named on the SDK's span; a defect keeps its
// words, which is what somebody debugging that worker reads.
import assert from "node:assert/strict";

import { test } from "vitest";

import { failThroughLayer, WORDS } from "./failed-spans.ts";

const { spans } = await failThroughLayer();
const said = (name: string) =>
  spans.filter((span) => span.name === name).map(({ status }) => status);

test("a typed failure and a refused input are named, not quoted", () => {
  assert.deepEqual(said("execute stand-in::read"), [
    "NoteNotFound",
    "invalid_input",
  ]);
});

test("a defect keeps its message", () => {
  assert.deepEqual(said("execute stand-in::crash"), [WORDS]);
});
