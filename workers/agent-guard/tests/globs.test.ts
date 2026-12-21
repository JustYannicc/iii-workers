import assert from "node:assert/strict";

import { test } from "vitest";

import { firstMatch, inventoryMatcher } from "../src/globs.ts";
import { DEFAULT_DENY } from "../src/settings.ts";

test("the first match stays in list order across bare ids, qualified ids and wildcards", () => {
  const lists = [
    ["x", "n/*", "x"],
    ["n/x", "*", "n/x"],
    ["n/x", "x", "n/*"],
    ["x", "n/x", "*"],
    ["n/*", "x", "n/x"],
    ["*x", "n/*", "x"],
    ["n/x", "m/x"],
    ["", "*"],
    [],
  ];
  for (const patterns of lists) {
    const match = inventoryMatcher(patterns);
    for (const namespace of ["n", "m", "", undefined]) {
      for (const id of ["x", "y", "", "x"]) {
        assert.equal(match(id, namespace), firstMatch(patterns, id, namespace));
      }
    }
  }
});

test("inventory matching agrees with single calls on namespace syntax and Unicode", () => {
  const ids = [
    "",
    "/",
    "/x",
    "a/b",
    "n/a/b",
    "n/",
    "n//x",
    "?/x",
    "*/x",
    "a?/x",
    "a.b",
    "aXb",
    "x?",
    ".+?^{}$()|[]\\",
    "雪",
    "🦊",
    "\uD83E",
    "\uDD8A",
    "é",
    "e\u0301",
    "x\n",
    "x\r",
    "x\u2028y",
    "x\u2029",
    "x\0y",
    "x*y",
  ];
  for (const pattern of [
    ...ids,
    "*",
    "**",
    "x*y",
    "n/*",
    "a?/*",
    "*/x",
    "🦊/**",
    "\uD83E*",
    "*\uDD8A",
  ]) {
    const match = inventoryMatcher([pattern]);
    for (const namespace of [undefined, "", "n", "a", "a?", "🦊", "n/a"]) {
      for (const id of ids) {
        assert.equal(
          match(id, namespace),
          firstMatch([pattern], id, namespace),
          JSON.stringify({ pattern, namespace, id })
        );
      }
    }
  }
});

test("each inventory reads the current rules and keeps its own snapshot", () => {
  const patterns = [...DEFAULT_DENY, "n/sample::*", "other::read"];
  const before = inventoryMatcher(patterns);
  patterns.splice(0, patterns.length, "sample::other");
  const after = inventoryMatcher(patterns);
  assert.equal(before("sample::read", "n"), "n/sample::*");
  assert.equal(before("sample::read", "m"), undefined);
  assert.equal(before("other::read", "n"), "other::read");
  assert.equal(after("other::read", "n"), undefined);
  assert.equal(after("sample::read", "n"), undefined);
  assert.equal(after("sample::other", "m"), "sample::other");
});
