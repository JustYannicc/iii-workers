import assert from "node:assert/strict";

import type { Route } from "pool-routing";
import { test } from "vitest";

import { answers, rememberAnswers } from "../src/proxy/answers.ts";

const slots = [
  { account: "one", provider: "codex" },
  { account: "two-b", provider: "claude" },
  { account: "three", provider: "codex" },
];
const read = (raw: string | null) => {
  const routes: Route[] = [];
  rememberAnswers(routes, raw, slots);
  return answers(routes);
};

test("each account's word is passed on by position", () => {
  assert.deepEqual(read("v1;one=closed;three=workspace"), [
    { position: 1, provider: "codex", word: "closed" },
    { position: 3, provider: "codex", word: "workspace" },
  ]);
  assert.deepEqual(read("v1"), []);
  assert.deepEqual(read("v1;one=proven,silent,7;three=learning,never,9"), [
    {
      answered: true,
      position: 1,
      provider: "codex",
      since: 7,
      word: "proven",
    },
    {
      answered: false,
      position: 3,
      provider: "codex",
      since: 9,
      word: "learning",
    },
  ]);
});

test("a later proxy's word is no word anybody has to know", () => {
  assert.deepEqual(read("v1;one=half_proven"), [
    { position: 1, provider: "codex", word: "other" },
  ]);
});

test("a header that cannot be understood is no list at all", () => {
  for (const raw of [
    null,
    "",
    "v2",
    "v1;four=proven",
    "v1;one",
    "v1;one=proven,silent",
    "v1;one=proven,quiet,7",
    "v1;one=proven,silent,0",
    "v1;one=Plus Plan",
    "v1;one=proven;one=proven",
  ]) {
    assert.equal(read(raw), undefined, String(raw));
  }
});
