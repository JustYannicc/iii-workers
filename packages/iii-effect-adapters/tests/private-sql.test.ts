import assert from "node:assert/strict";
import { inspect } from "node:util";

import { Cause, Effect, ErrorReporter, Exit, Layer, Logger } from "effect";
import { SqlError } from "effect/sql";
import { test } from "vitest";

import { privateSql } from "../src/private-sql.ts";

const marker = "synthetic_bound_value";
const failure = new SqlError.SqlError({
  reason: new SqlError.ConnectionError({
    message: marker,
    cause: new Error(marker),
  }),
});

test("private SQL isolates logs and reporters and returns a fresh error without driver details", async () => {
  const output: string[] = [];
  const recorder = Layer.merge(
    ErrorReporter.layer([
      ErrorReporter.make(({ error }) => {
        output.push(inspect(error));
      }),
    ]),
    Logger.layer([
      Logger.make(({ message }) => {
        output.push(inspect(message));
      }),
    ])
  );
  const inside = Effect.logError(marker).pipe(
    Effect.andThen(Effect.fail(failure)),
    Effect.withErrorReporting
  );
  const safe = await Effect.runPromise(
    Effect.gen(function* observe() {
      const error = yield* Effect.flip(privateSql(inside));
      yield* Effect.logError("outside-log");
      yield* Effect.flip(
        Effect.fail(
          new SqlError.ConnectionError({
            cause: undefined,
            message: "outside-report",
          })
        ).pipe(Effect.withErrorReporting)
      );
      return error;
    }).pipe(Effect.provide(recorder))
  );
  assert.equal(safe.reason, "unavailable");
  assert.equal(safe.outcome, "uncertain");
  const details = inspect([safe, output], { depth: 20 });
  assert.match(details, /outside-log/u);
  assert.match(details, /outside-report/u);
  assert.ok(!details.includes(marker));
});

test("cleanup defects and combined failures cannot surface details or claim a safe retry", async () => {
  const conflict = new SqlError.SqlError({
    reason: new SqlError.SerializationError({ cause: marker }),
  });
  const combined = Cause.combine(Cause.fail(conflict), Cause.die(failure));
  const errors = await Effect.runPromise(
    Effect.all(
      [
        Effect.failCause(combined),
        Effect.die(failure),
        Effect.fail(conflict),
      ].map((effect) => Effect.flip(privateSql(effect)))
    )
  );
  for (const error of errors) {
    assert.equal(error.outcome, "uncertain");
    assert.ok(!inspect(error, { depth: 20 }).includes(marker));
  }
  assert.equal(errors[2]?.reason, "conflict");
});

test("success, safe domain failures and interruption are preserved", async () => {
  assert.equal(await Effect.runPromise(privateSql(Effect.succeed(1))), 1);
  assert.equal(
    await Effect.runPromise(Effect.flip(privateSql(Effect.fail("denied")))),
    "denied"
  );
  const exit = await Effect.runPromiseExit(privateSql(Effect.interrupt));
  assert.ok(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
});

test("cancellation wins over a simultaneous driver failure without copying its cause", async () => {
  const mixed = Cause.combine(Cause.interrupt(), Cause.fail(failure));
  const exit = await Effect.runPromiseExit(privateSql(Effect.failCause(mixed)));
  assert.ok(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
  assert.ok(!inspect(exit, { depth: 20 }).includes(marker));
});
