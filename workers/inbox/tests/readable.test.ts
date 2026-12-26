import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { shownOf } from "../src/decide/shown.ts";
import { obstacleIn } from "../src/readable.ts";
import { held } from "./decide-world.ts";

const RANDOM = "Xk29fjQ0aLm3";
const GIVEN = ["password", "abcdefgh"].join("=");
/** A value so many lists deep. */
const nested = (depth: number): Schema.Json =>
  depth === 0 ? 1 : [nested(depth - 1)];
const after = (line: string) => ({
  script: `first()\nsecond()\n${line}\nend()`,
});

test.each([
  [`token = "${RANDOM}"`, "odd_words"],
  ["password: correcthorse", "credential"],
  [`key = "AKIA${"A".repeat(16)}"`, "credential"],
  ['token = os.environ.get("TOKEN") or "none"', "fallback"],
  [`token = get_token(${"name, ".repeat(80)}name)`, "long_line"],
])("%s is said with its line and why, and nothing of it", (line, why) => {
  const found = obstacleIn(after(line));
  assert.deepEqual(found, { line: 3, path: ["script"], why });
});

test("what the page shows whole has nothing in its way", () => {
  for (const values of [
    after('token = os.environ["TOKEN"]'),
    after("print(1)\u200B # ex\u0430mple"),
    { count: 3, list: ["a", null, true] },
    "a text alone",
  ]) {
    assert.equal(obstacleIn(values), undefined);
  }
});

test("where it stands is said for lists, names and a text alone", () => {
  assert.deepEqual(obstacleIn({ env: [{ a: "b" }, "x\ntoken=abcdefgh1"] }), {
    line: 2,
    path: ["env", 1],
    why: "credential",
  });
  assert.deepEqual(obstacleIn({ in: { [GIVEN]: 1 } }), {
    line: 1,
    path: ["in"],
    why: "credential",
  });
  assert.deepEqual(obstacleIn(GIVEN), {
    line: 1,
    path: [],
    why: "credential",
  });
});

test("too much, and a number that can't be shown, are said without a place", () => {
  assert.deepEqual(
    obstacleIn({ a: "x ".repeat(30_000), b: "y ".repeat(30_000) }),
    {
      why: "too_long",
    }
  );
  assert.deepEqual(obstacleIn({ id: 2 ** 60 }), { why: "number" });
});

test("a value JSON has no word for hides nothing from the check", () => {
  assert.deepEqual(obstacleIn({ count: Number.NaN, script: GIVEN }), {
    line: 1,
    path: ["script"],
    why: "credential",
  });
});

test("a text only its length is wrong with is not called a credential", () => {
  // The page's look ends in the middle of the line, where it can't tell.
  const line = 'token = os.environ["TOKEN"]';
  const text = `${"x ".repeat(52_035)}\n${line}\n`;
  const { blocked } = shownOf({ ...held, arguments: { text } });
  assert.deepEqual(blocked, ["credential"]);
  assert.deepEqual(obstacleIn({ text }), { why: "too_long" });
});

test("many levels are looked through in time", () => {
  const started = performance.now();
  assert.equal(obstacleIn([GIVEN, nested(2000)])?.why, "credential");
  assert.ok(performance.now() - started < 1000);
});

test("it never says other than the page", () => {
  const values: readonly Schema.Json[] = [
    after('token = os.environ["TOKEN"]'),
    after("TOKEN=$(tool login)\n./run.sh"),
    after(`token = f(\n  "${RANDOM}")`),
    { deep: nested(40) },
    { a: "\u0430".repeat(99_000) },
    { a: "<redacted>" },
    { id: 2 ** 60 },
    {},
  ];
  for (const each of values) {
    const { blocked } = shownOf({ ...held, arguments: each });
    assert.equal(obstacleIn(each) === undefined, blocked.length === 0);
  }
});
