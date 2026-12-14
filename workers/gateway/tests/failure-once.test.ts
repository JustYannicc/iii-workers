import assert from "node:assert/strict";

import { Effect, Logger, References, Schema } from "effect";
import * as Cause from "effect/Cause";
import { test } from "vitest";

import { failureKind, sayFailure, sayRecovered } from "../src/failure-once.ts";
import type { FailureMemory } from "../src/failure-once.ts";

class Unreachable extends Schema.TaggedError<Unreachable>()("Unreachable", {
  reason: Schema.String,
}) {}

const logged = async (effect: Effect.Effect<void>) => {
  const lines: { level: string; message: string; annotations: string }[] = [];
  await Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Logger.layer([
          Logger.make(({ fiber, logLevel, message }) => {
            const annotations = fiber.getRef(References.CurrentLogAnnotations);
            lines.push({
              annotations: JSON.stringify(annotations),
              level: logLevel,
              message: JSON.stringify(message),
            });
          }),
        ])
      )
    )
  );
  return lines;
};

const private_ = new Unreachable({
  reason: "someone@example.com in /srv/auth/one.json",
});

test("a repeating call says a failure once per change and once when it works again", async () => {
  const memory: FailureMemory = new Map();
  const lines = await logged(
    Effect.gen(function* repeat() {
      yield* sayFailure(
        memory,
        "main",
        "the history sync",
        Cause.fail(private_)
      );
      yield* sayFailure(
        memory,
        "main",
        "the history sync",
        Cause.fail(private_)
      );
      yield* sayFailure(memory, "main", "the history sync", Cause.die("boom"));
      yield* sayRecovered(memory, "main", "the history sync");
      yield* sayRecovered(memory, "main", "the history sync");
    })
  );
  assert.deepEqual(
    lines.map(({ level, message }) => [level, message]),
    [
      ["Warn", '["the history sync failed"]'],
      ["Warn", '["the history sync failed"]'],
      ["Info", '["the history sync works again"]'],
    ]
  );
  assert.match(lines[0]?.annotations ?? "", /"code":"Unreachable"/u);
  assert.match(lines[1]?.annotations ?? "", /"code":"defect"/u);
  for (const line of lines) {
    assert.doesNotMatch(
      line.message + line.annotations,
      /example\.com|one\.json/u
    );
  }
});

test("a failure's kind is its tag, never its message", () => {
  assert.equal(failureKind(Cause.fail(private_)), "Unreachable");
  assert.equal(failureKind(Cause.fail("plain")), "failure");
  assert.equal(failureKind(Cause.die("boom")), "defect");
  assert.equal(failureKind(Cause.interrupt()), "interrupted");
});
