// A call that repeats says its failure once per change of what it says, and once when it works
// again: never swallowed, and not said again every run while it lasts.
import assert from "node:assert/strict";

import { Effect, Logger, Option, Schema } from "effect";
import { test } from "vitest";

import { saidOnce } from "../src/said-once.ts";

/** Runs the steps in order with a logger that keeps each line, level first. */
const said = async (
  steps: readonly Effect.Effect<Option.Option<string>>[]
): Promise<{
  readonly lines: string[];
  readonly values: Option.Option<string>[];
}> => {
  const lines: string[] = [];
  const logger = Logger.make(({ logLevel, message }) => {
    lines.push(`${logLevel}: ${String(message)}`);
  });
  const values = await Effect.runPromise(
    Effect.all(steps).pipe(Effect.provide(Logger.layer([logger])))
  );
  return { lines, values };
};

/** A failure as a test's call would fail. */
class Down extends Schema.TaggedError<Down>()("Down", { why: Schema.String }) {
  override get message() {
    return this.why;
  }
}

const failing = (why: string) =>
  saidOnce("Reading the test's settings", Effect.fail(new Down({ why })));
const working = saidOnce("Reading the test's settings", Effect.succeed("ok"));

test("a failure is said once per change, its recovery once, and nothing while nothing changes", async () => {
  const { lines, values } = await said([
    working,
    failing("the engine is down"),
    failing("the engine is down"),
    failing("the engine is down"),
    failing("the entry is unreadable"),
    working,
    working,
  ]);
  assert.deepEqual(lines, [
    "Warn: Reading the test's settings failed: the engine is down",
    "Warn: Reading the test's settings failed: the entry is unreadable",
    "Info: Reading the test's settings works again",
  ]);
  assert.deepEqual(
    values.map((value) => Option.getOrNull(value)),
    ["ok", null, null, null, null, "ok", "ok"]
  );
});

test("each place keeps its own account of what it said", async () => {
  const { lines } = await said([
    saidOnce("Place one", Effect.fail(new Down({ why: "down" }))),
    saidOnce("Place two", Effect.fail(new Down({ why: "down" }))),
    saidOnce("Place one", Effect.fail(new Down({ why: "down" }))),
  ]);
  assert.deepEqual(lines, [
    "Warn: Place one failed: down",
    "Warn: Place two failed: down",
  ]);
});
