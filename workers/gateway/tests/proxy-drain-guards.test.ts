import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Clock, Deferred, Effect, Fiber, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  createLeaseTable,
  fenced,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import {
  DrainTimeout,
  lockSlot,
  waitForIdle,
} from "../src/proxy/account-drain.ts";
import { createRouteState, postgres } from "./team-postgres.ts";

const run = async <E>(program: Effect.Effect<void, E, SqlClient.SqlClient>) => {
  await Effect.runPromise(
    program.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
};
const account = "one";
const claim = { step: "claim", digest: "a".repeat(64) } as const;
const commit = { ...claim, step: "commit" } as const;
const mismatched = { ...commit, digest: "b".repeat(64) };
const setup = Effect.gen(function* start() {
  yield* createLeaseTable;
  yield* createRouteState;
  const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
  let holds = 0;
  let locks = 0;
  const waiting = yield* Deferred.make<undefined>();
  const drain = {
    accounts: [account, "two"],
    drainMs: 200,
    liveHolds: () =>
      Effect.gen(function* poll() {
        locks += 1;
        if (locks === 2) {
          yield* Deferred.succeed(waiting, undefined);
        }
        return holds;
      }),
  };
  const audit = yield* accountAudit(token, drain);
  const sql = yield* SqlClient.SqlClient;
  const rows = sql`SELECT phase,outcome FROM pool_account_audit WHERE pool=${token.pool} ORDER BY started_at`;
  let calls = 0;
  const swap = Effect.sync(() => {
    calls += 1;
    return "applied" as const;
  });
  return {
    token,
    drain,
    audit,
    waiting,
    rows,
    swap,
    calls: () => calls,
    setHolds: (count: number) => {
      holds = count;
    },
  };
});

test("interrupting a drain releases its exclusion for the next operation", async () => {
  await run(
    Effect.gen(function* interrupt() {
      const { audit, waiting, rows, setHolds, swap, calls } = yield* setup;
      setHolds(1);
      const fiber = yield* Effect.forkChild(
        audit.perform(account, "refresh", swap, claim)
      );
      yield* Deferred.await(waiting);
      yield* Fiber.interrupt(fiber);
      assert.deepEqual(yield* rows, [
        { phase: "abandoned", outcome: "abandoned" },
      ]);

      assert.equal(calls(), 0);
      setHolds(0);
      yield* audit.perform(account, "refresh", swap, claim);
      assert.equal(calls(), 1);
    })
  );
});

test("the lock validates the account, live count and two minute ceiling", async () => {
  await run(
    Effect.gen(function* limits() {
      const { token, drain, setHolds } = yield* setup;
      setHolds(2);
      assert.equal(
        yield* lockSlot(token, "two", { ...drain, drainMs: 119_999 }),
        2
      );
      assert.equal(
        yield* Effect.isFailure(lockSlot(token, "three", drain)),
        true
      );
      assert.equal(
        yield* Effect.isFailure(
          lockSlot(token, account, { ...drain, drainMs: 120_000 })
        ),
        true
      );
      for (const drainMs of [0, 1.5]) {
        assert.equal(
          yield* Effect.isFailure(
            lockSlot(token, account, { ...drain, drainMs })
          ),
          true
        );
      }
      for (const n of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        setHolds(n);
        assert.equal(
          yield* Effect.isFailure(lockSlot(token, account, drain)),
          true
        );
      }
    })
  );
});

test("a refresh commit requires a current claim even on an idle account", async () => {
  await run(
    Effect.gen(function* unclaimed() {
      const { audit, rows, swap, calls } = yield* setup;
      assert.equal(
        yield* Effect.isFailure(
          audit.perform(account, "refresh", swap, commit)
        ),
        true
      );
      assert.equal(calls(), 0);
      assert.deepEqual(yield* rows, []);
    })
  );
});

test.each([
  ["matching", commit],
  ["mismatched", mismatched],
] as const)(
  "a %s commit waits for live holds to clear before swapping",
  async (_, step) => {
    await run(
      Effect.gen(function* draining() {
        const { audit, rows, swap, calls, setHolds } = yield* setup;
        yield* audit.perform(account, "refresh", swap, claim);
        setHolds(1);
        const fiber = yield* Effect.forkChild(
          audit.perform(account, "refresh", swap, step)
        );
        yield* TestClock.adjust(50);
        assert.equal(calls(), 1);
        assert.deepEqual(yield* rows, [{ phase: "draining", outcome: null }]);
        setHolds(0);
        yield* TestClock.adjust(50);
        yield* Fiber.join(fiber);
        assert.equal(calls(), 2);
        assert.deepEqual(yield* rows, [
          { phase: "pending", outcome: "applied" },
        ]);
      })
    );
  }
);

test("even a matching commit waits for outstanding holds and keeps the claim on timeout", async () => {
  await run(
    Effect.gen(function* busy() {
      const { audit, rows, swap, calls, setHolds } = yield* setup;
      yield* audit.perform(account, "refresh", swap, claim);
      setHolds(1);
      const fiber = yield* Effect.forkChild(
        Effect.flip(audit.perform(account, "refresh", swap, commit))
      );
      yield* TestClock.adjust(200);
      assert.ok((yield* Fiber.join(fiber)) instanceof DrainTimeout);
      assert.equal(calls(), 1);
      assert.deepEqual(yield* rows, [{ phase: "claimed", outcome: null }]);
      setHolds(0);
      yield* audit.perform(account, "refresh", swap, commit);
      assert.equal(calls(), 2);
    })
  );
});

test("a standalone journal refuses a mismatched digest without a drain", async () => {
  await run(
    Effect.gen(function* standalone() {
      const { token, swap, rows, calls } = yield* setup;
      const audit = yield* accountAudit(token);
      yield* audit.perform(account, "refresh", swap, claim);
      assert.equal(
        yield* Effect.isFailure(
          audit.perform(account, "refresh", swap, mismatched)
        ),
        true
      );
      assert.deepEqual(yield* rows, [{ phase: "claimed", outcome: null }]);
      assert.equal(calls(), 1);
    })
  );
});

test("a refresh step is invalid on other operations and a disconnect abandons each drain", async () => {
  await run(
    Effect.gen(function* disconnect() {
      const { audit, swap, calls, rows } = yield* setup;
      for (const op of [
        "account.enroll",
        "account.sign_in",
        "account.retire",
      ] as const) {
        assert.equal(
          yield* Effect.isFailure(audit.perform(account, op, swap, claim)),
          true
        );
        const outcome = yield* Effect.result(
          audit.perform(account, op, swap, undefined, AbortSignal.abort())
        );
        assert.ok(
          outcome._tag === "Failure" && outcome.failure instanceof DrainTimeout
        );
      }
      assert.equal(calls(), 0);
      yield* audit.perform(account, "refresh", swap, claim);
      assert.ok(
        (yield* Effect.flip(
          audit.perform(
            account,
            "refresh",
            swap,
            mismatched,
            AbortSignal.abort()
          )
        )) instanceof DrainTimeout
      );
      assert.equal(calls(), 1);
      assert.deepEqual((yield* rows).at(-1), {
        phase: "claimed",
        outcome: null,
      });
    })
  );
});

test.each(["deadline", "disconnect"])(
  "a pending transaction returned after %s is abandoned before swap",
  async (reason) => {
    await run(
      Effect.gen(function* late() {
        const { token, drain, rows } = yield* setup;
        const sql = yield* SqlClient.SqlClient;
        const id = randomUUID();
        yield* sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation,phase) VALUES(${id},${token.pool},${token.generation},${account},'account.retire','draining')`;
        const started = yield* Clock.monotonicTimeNanos;
        const peer = new AbortController();
        const transaction = <A, E>(
          body: Effect.Effect<A, E, SqlClient.SqlClient>
        ) =>
          fenced(token, body).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.tap(() =>
              reason === "deadline"
                ? TestClock.adjust(drain.drainMs)
                : Effect.sync(() => {
                    peer.abort();
                  })
            )
          );
        const outcome = yield* Effect.result(
          waitForIdle(
            token,
            account,
            id,
            drain,
            started,
            transaction,
            peer.signal
          )
        );
        assert.ok(
          outcome._tag === "Failure" && outcome.failure instanceof DrainTimeout
        );
        assert.deepEqual(yield* rows, [
          { phase: "abandoned", outcome: "abandoned" },
        ]);
      })
    );
  }
);
