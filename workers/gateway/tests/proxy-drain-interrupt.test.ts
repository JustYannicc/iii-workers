import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { createRouteState, postgres } from "./team-postgres.ts";

// Pause after PostgreSQL commits, before the caller sees the result.
const exercise = (boundary: "reservation" | "pending" | "commit") =>
  Effect.gen(function* interruptAtCommit() {
    yield* createLeaseTable;
    yield* createRouteState;
    const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
    const sql = yield* SqlClient.SqlClient;
    const committed = yield* Deferred.make<undefined>();
    const resume = yield* Deferred.make<undefined>();
    let remaining = 0;
    const withTransaction: typeof sql.withTransaction = (body) =>
      sql.withTransaction(body).pipe(
        Effect.tap(() =>
          Effect.suspend(() => {
            remaining -= 1;
            return remaining === 0
              ? Deferred.succeed(committed, undefined).pipe(
                  Effect.andThen(Deferred.await(resume))
                )
              : Effect.void;
          })
        )
      );
    const client = Object.assign(sql.bind(undefined), sql, { withTransaction });
    const account = "one";
    const audit = yield* accountAudit(token, {
      accounts: [account],
      drainMs: 30_000,
      liveHolds: () => Effect.succeed(0),
    }).pipe(Effect.provideService(SqlClient.SqlClient, client));
    const claim = { step: "claim", digest: "a".repeat(64) } as const;
    if (boundary === "commit") {
      yield* audit.perform(
        account,
        "refresh",
        Effect.succeed("applied"),
        claim
      );
    }
    let calls = 0;
    const swap = Effect.sync(() => {
      calls += 1;
      return "applied" as const;
    });
    remaining = boundary === "reservation" ? 1 : 2;
    const step =
      boundary === "commit"
        ? { step: "commit" as const, digest: "b".repeat(64) }
        : claim;
    const fiber = yield* Effect.forkChild(
      audit.perform(account, "refresh", swap, step)
    );
    yield* Deferred.await(committed);
    const rows = sql`SELECT phase,outcome FROM pool_account_audit WHERE pool=${token.pool}`;
    assert.deepEqual(yield* rows, [
      {
        phase: boundary === "reservation" ? "draining" : "pending",
        outcome: null,
      },
    ]);
    const stop = yield* Effect.forkChild(Fiber.interrupt(fiber), {
      startImmediately: true,
    });
    yield* Deferred.succeed(resume, undefined);
    yield* Fiber.join(stop);
    assert.equal(calls, 0);
    assert.deepEqual(yield* rows, [
      boundary === "commit"
        ? { phase: "claimed", outcome: null }
        : { phase: "abandoned", outcome: "abandoned" },
    ]);
    yield* audit.perform(account, "refresh", swap, step);
    assert.equal(calls, 1);
  }).pipe(Effect.provide(postgres));

for (const boundary of ["reservation", "pending", "commit"] as const) {
  test(`an interruption after the ${boundary} transaction releases only unsent work`, async () => {
    await Effect.runPromise(exercise(boundary));
  });
}
