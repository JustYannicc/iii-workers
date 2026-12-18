import assert from "node:assert/strict";
import { inspect } from "node:util";

import { Cause, Effect, Exit } from "effect";
import { SqlError } from "effect/sql";
import { test } from "vitest";

import { LedgerError, restricted } from "../src/ingest.ts";

test("bound storage failures even when transaction cleanup also fails", () => {
  const canary = "synthetic-driver-detail";
  const defect = new SqlError.SqlError({
    reason: new SqlError.ConnectionError({
      message: canary,
      cause: new Error(canary),
    }),
  });
  const conflict = new LedgerError({ reason: "conflict" });
  const operations: readonly Effect.Effect<
    never,
    LedgerError | SqlError.SqlError
  >[] = [
    Effect.fail(defect),
    Effect.die(defect),
    Effect.failCause(Cause.combine(Cause.fail(conflict), Cause.die(defect))),
  ];
  for (const op of operations) {
    const failure = Effect.runSync(Effect.flip(restricted(op)));
    assert.equal(failure.reason, "incomplete");
    assert.ok(!inspect(failure, { depth: 10 }).includes(canary));
  }
  assert.equal(
    Effect.runSync(Effect.flip(restricted(Effect.fail(conflict)))),
    conflict
  );
  const interrupted = Effect.runSyncExit(restricted(Effect.interrupt));
  assert.ok(
    Exit.isFailure(interrupted) && Cause.hasInterruptsOnly(interrupted.cause)
  );
});
