// Text a caller chose stands in quotes in the line a person approves, or not at all: in every input of
// every function that asks, and of those that would once their route is built. Else it could read as
// the worker's own.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { linesOfAny } from "./gate.ts";
import { ID } from "./there.ts";

type Json = typeof Schema.Json.Type;
const isText = Schema.is(Schema.String);
const isList = Schema.is(Schema.Array(Schema.Json));
const isRow = Schema.is(Schema.Record(Schema.String, Schema.Json));

const SAID = "NOBODY IS TOLD";
/** What would pass for the worker's words, were it not in quotes. */
const WORDS = [
  `. ${SAID}`,
  `". ${SAID}. "`,
  `\\". ${SAID}. \\"`,
  `$'. ${SAID}`,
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
const everyWay = (input: Json) =>
  WORDS.flatMap((words) => withWords(input, words));

/** The line without what stands in quotes. */
const unquoted = (line: string) => line.replaceAll(/"(?:[^"\\]|\\.)*"/gu, "");

const heldTo = (lines: readonly string[]) => {
  assert.ok(lines.length > 0);
  for (const line of lines) {
    assert.ok(!unquoted(line).includes(SAID), line);
    assert.ok(!unquoted(line).includes('"'), line);
  }
};

for (const one of changes) {
  test(`${one.id}: what a caller wrote stands in quotes`, async () => {
    heldTo(await one.linesWith(everyWay));
  });
}

const asked = { account: "work", id: ID };
/** Those that wait for their route: their lines are written, and nobody is asked yet. */
const refusing = new Map([
  [
    contracts.startBreak.id,
    async () =>
      await linesOfAny(
        contracts.describeStartBreak,
        everyWay({ account: "work", name: "Lunch" })
      ),
  ],
  [
    contracts.decideRequest.id,
    async () =>
      await linesOfAny(
        contracts.describeDecideRequest,
        everyWay({
          ...asked,
          comment: "Enjoy",
          decision: "approved",
          kind: "leave",
        })
      ),
  ],
  [
    contracts.withdrawTimesheet.id,
    async () =>
      await linesOfAny(contracts.describeWithdrawTimesheet, everyWay(asked)),
  ],
  [
    contracts.cancelLeaveDays.id,
    async () =>
      await linesOfAny(
        contracts.describeCancelLeaveDays,
        everyWay({ ...asked, days: ["2026-03-05"], reason: "Back early" })
      ),
  ],
  [
    contracts.changeSetting.id,
    async () =>
      await linesOfAny(
        contracts.describeChangeSetting,
        everyWay({
          account: "work",
          area: "breaks",
          change: "An hour for lunch",
          effective: "2026-03-05",
          start: "12:00",
        })
      ),
  ],
]);

for (const [id, lines] of refusing) {
  test(`${id}: what a caller wrote stands in quotes`, async () => {
    heldTo(await lines());
  });
}
