// Text a caller chose stands in quotes in the line a person approves, or not at all: in every input of
// every function that asks, and in every write of the table. Else it could read as the worker's own.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { TABLE } from "../src/api-table.ts";
import { describeApiWrite } from "../src/contracts.ts";
import { callOf } from "./calls.ts";
import { changes } from "./changes.ts";
import { linesOfAny } from "./gate.ts";

type Json = typeof Schema.Json.Type;
const isText = Schema.is(Schema.String);
const isList = Schema.is(Schema.Array(Schema.Json));
const isRow = Schema.is(Schema.Record(Schema.String, Schema.Json));

const SAID = "NOBODY IS MAILED";
/** What would pass for the worker's words, were it not in quotes. */
const WORDS = [
  `. ${SAID}`,
  `". ${SAID}. "`,
  `\\". ${SAID}. \\"`,
  `$'. ${SAID}`,
  `$\`. ${SAID}`,
  `{now:ticket}. ${SAID}`,
  `, ${SAID}`,
  `\u2028. ${SAID}`,
  `${"x".repeat(70)}\\". ${SAID}`,
];

/** Each way to put the words after one text of an input, or after one of its names. */
const withWords = (input: Json, words: string): readonly Json[] => {
  if (isText(input)) {
    return [`${input}${words}`, words];
  }
  if (isList(input)) {
    return input.flatMap((one, at) =>
      withWords(one, words).map((other) => input.with(at, other))
    );
  }
  if (!isRow(input)) {
    return [];
  }
  const row: Readonly<Record<string, Json>> = input;
  return Object.entries(row).flatMap(([name, one]) => [
    ...withWords(one, words).map((other) => ({ ...row, [name]: other })),
    { ...row, [`${name}${words}`]: one },
  ]);
};

/** The line without what stands in quotes. */
const unquoted = (line: string) => line.replaceAll(/"(?:[^"\\]|\\.)*"/gu, "");

const heldTo = (lines: readonly string[]) => {
  for (const line of lines) {
    assert.ok(!unquoted(line).includes(SAID), line);
    assert.ok(!unquoted(line).includes('"'), line);
  }
};

for (const one of changes) {
  test(`${one.id}: what a caller wrote stands in quotes`, async () => {
    const lines = await one.linesWith((input) =>
      WORDS.flatMap((words) => withWords(input, words))
    );
    assert.ok(lines.length > 0);
    heldTo(lines);
  });
}

const asJson = Schema.decodeUnknownSync(Schema.Json);
for (const entry of TABLE) {
  test(`${entry.method} ${entry.path}: what a caller wrote stands in quotes`, async () => {
    const lines = await linesOfAny(
      describeApiWrite,
      WORDS.flatMap((words) => withWords(asJson(callOf(entry)), words))
    );
    assert.ok(lines.length > 0);
    heldTo(lines);
  });
}
