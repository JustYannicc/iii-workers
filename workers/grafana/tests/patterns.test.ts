// Which texts a silence's pattern matches: the same as JavaScript says, and at once.
import assert from "node:assert/strict";

import { test } from "vitest";

import { describeCreateSilence } from "../src/contracts.ts";
import { patternOf } from "../src/patterns.ts";
import { linesOf } from "./gate.ts";

const TEXTS = [
  "",
  "a",
  "ab",
  "aab",
  "Disk full",
  "prod",
  "prod-eu-1",
  "PROD",
  "203.0.113.7:9",
  "~zq:9 \u03A9",
  "x_y-z.",
  "a|b",
  "[a]:",
  "[:",
  "\u{1F680}",
];
const PATTERNS = [
  "",
  ".*",
  ".+",
  "x?",
  "a{2}b",
  "a{1,}b?",
  "a{0,1}b{0}",
  "(?:a|ab)(?:b|)",
  "(a|b)+",
  "(?:(?:a?)*)*b",
  "(?:a*b?){2,3}",
  "prod|staging",
  "prod(-(eu|us)-[0-9]+)?",
  "(?<env>prod).*",
  "(?i:PrOd)",
  "(?i:p(?-i:R)od)|PROD",
  String.raw`\w+`,
  String.raw`\w*\b.*`,
  String.raw`(?:\Ba|a)b`,
  String.raw`\p{L}+ \p{Ll}+`,
  String.raw`[^\]a]+`,
  String.raw`[\w.\-]+`,
  String.raw`\d+(?:\.\d+){3}:\d`,
  String.raw`a\|b`,
  String.raw`\x61\u0062?`,
  "^Disk full$",
  "^$|a.??b*?",
  "[A-Za-z][^~]+",
  String.raw`[^\]\[]+`,
  String.raw`[\[:a]+`,
  ".{4}",
  ".",
];

test("a pattern matches the texts JavaScript says it does", () => {
  for (const pattern of PATTERNS) {
    const matches = patternOf(pattern);
    const says = new RegExp(`^(?:${pattern})$`, "su");
    assert.deepEqual(
      TEXTS.filter((text) => matches?.(text) === true),
      TEXTS.filter((text) => says.test(text)),
      pattern
    );
  }
});

test("one that is no pattern, or that Alertmanager does not know, cannot be read", () => {
  for (const pattern of [
    "(",
    "a**",
    "[a",
    "(?i)disk",
    "(?=a)a",
    "(?<!a)b",
    // Go reads one class of brackets here, JavaScript something that matches nothing.
    "[^][]+",
    "[][]",
    "[]a]",
    "[[:alpha:][x]",
    "[a[:digit:]b]",
    "[^[]+",
    "[a[|]{2}",
    String.raw`[\][]`,
    String.raw`(a)\1`,
    String.raw`(?<x>a)\k<x>`,
  ]) {
    assert.equal(patternOf(pattern), undefined, pattern);
  }
});

const silence = (value: string, times = 1) => ({
  comment: "x",
  matchers: Array.from({ length: times }, () => ({
    name: "a",
    regex: true,
    value,
  })),
  minutes: 5,
});

test("a pattern made to be slow is read at once", async () => {
  // The time this process computes, which other programs on the machine do not change.
  const started = process.cpuUsage();
  const lines = await linesOf(describeCreateSilence, [
    silence("(?:.|.)*(?:.|.){16}~~"),
    silence("(?:.|.)*(?:.|.){16}"),
    silence("(?:(?:(?:.*)*)*)*x{0,9}"),
    silence(`${".*".repeat(45)}~~`),
    silence("(?:.*){30}~~"),
    silence(`${"(".repeat(30)}.${"*)".repeat(30)}~~`),
    silence("(?:.|.)*".repeat(200_000)),
    silence("(.|.)*~", 20_000),
  ]);
  assert.deepEqual(
    lines.map((line) => line.split(" whose ")[0]),
    [
      "Silence every alert",
      "Silence ALL ALERTS",
      "Silence ALL ALERTS",
      "Silence every alert",
      "Silence every alert",
      "Silence every alert",
      lines[6],
      lines[7],
    ]
  );
  for (const line of lines.slice(6)) {
    assert.match(line, /^This will be refused: the person could not read all/u);
  }
  assert.ok(process.cpuUsage(started).user < 5_000_000);
});
