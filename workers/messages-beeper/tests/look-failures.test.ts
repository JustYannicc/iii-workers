import assert from "node:assert/strict";

import { Effect, Logger } from "effect";
import { test } from "vitest";

import { lastFailure, reportLook } from "../src/look-failures.ts";
import type { LookFailure } from "../src/look-failures.ts";

// What the timer says about a run of looks: each change once, never a failure swallowed, never one
// repeated every few seconds.

const unavailable: LookFailure = {
  _tag: "BackendUnavailable",
  message: "Beeper Desktop did not answer",
};
const refused: LookFailure = {
  _tag: "Refused",
  message: "the key was refused",
};

/** The lines the timer logs for these looks, in order (a look that worked is undefined). */
const reported = async (
  looks: readonly (LookFailure | undefined)[]
): Promise<string[]> => {
  const seen: string[] = [];
  const logger = Logger.make(({ logLevel, message }) => {
    seen.push(`${logLevel}: ${String(message)}`);
  });
  await Effect.runPromise(
    Effect.gen(function* run() {
      const last = yield* lastFailure();
      for (const look of looks) {
        yield* reportLook(last, look);
      }
    }).pipe(Effect.provide(Logger.layer([logger])))
  );
  return seen;
};

test("a failure repeating at every look is reported once", async () => {
  const lines = await reported([unavailable, unavailable, unavailable]);
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /Warn.*messages-beeper look failed/u);
});

test("a different failure is reported again, and the first look that works once", async () => {
  const lines = await reported([
    unavailable,
    refused,
    refused,
    undefined,
    undefined,
  ]);
  assert.equal(lines.length, 3);
  assert.match(lines[0] ?? "", /Warn/u);
  assert.match(lines[1] ?? "", /Warn/u);
  assert.match(lines[2] ?? "", /Info.*looks work again/u);
});

test("looks that work say nothing", async () => {
  assert.deepEqual(await reported([undefined, undefined]), []);
});
