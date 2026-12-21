import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Clock, Deferred, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { DrainTimeout } from "../src/proxy/account-drain.ts";
import { liveHolds as countHolds } from "../src/routing/drain.ts";
import { account, arrange, run } from "./proxy-drain-fixture.ts";
import { createRouteState, postgres } from "./team-postgres.ts";

const setup = arrange(true);
test.each(["settled", "timeout"])(
  "a vault swap does not run while a router hold on the same account is live (%s)",
  async (ending) => {
    await run(
      Effect.gen(function* liveDispatch() {
        const { principal, router, admit, rows, audit, drain } =
          yield* arrange(false);
        const live = yield* admit;
        yield* router.checkDispatch(live, principal, "version");
        const waiting = yield* admit;
        assert.deepEqual([live.account, waiting.account], ["one", "one"]);
        let swaps = 0;
        const swap = Effect.sync(() => {
          swaps += 1;
          return "applied" as const;
        });
        const change = yield* Effect.forkChild(
          Effect.result(audit.perform(account, "account.sign_in", swap))
        );
        yield* TestClock.adjust(50);
        assert.equal(swaps, 0);
        assert.deepEqual(yield* rows, [{ phase: "draining", outcome: null }]);
        const refusal = yield* Effect.flip(
          router.checkDispatch(waiting, principal, "version")
        );
        assert.equal(refusal.reason, "capacity");
        yield* router.finish(waiting, { kind: "never_dispatched" });
        yield* TestClock.adjust(50);
        assert.equal(swaps, 0);
        assert.deepEqual(yield* rows, [{ phase: "draining", outcome: null }]);
        if (ending === "settled") {
          yield* router.finish(live, { kind: "completed" });
          yield* TestClock.adjust(50);
          const result = yield* Fiber.join(change);
          assert.equal(result._tag, "Success");
          assert.equal(swaps, 1);
          assert.deepEqual(yield* rows, [
            { phase: "pending", outcome: "applied" },
          ]);
        } else {
          yield* TestClock.adjust(drain.drainMs - 100);
          const result = yield* Fiber.join(change);
          assert.ok(
            result._tag === "Failure" && result.failure instanceof DrainTimeout
          );
          assert.equal(swaps, 0);
          assert.deepEqual(yield* rows, [
            { phase: "abandoned", outcome: "abandoned" },
          ]);
          yield* router.finish(live, { kind: "completed" });
          assert.equal(swaps, 0);
        }
      })
    );
  }
);

test("continuous admissions cannot extend a drain or start a second ticket", async () => {
  await run(
    Effect.gen(function* draining() {
      for (const complete of [false, true]) {
        const { router, admit, other, poll, drain, audit, rows, exclusions } =
          yield* setup;
        const ticket = yield* other;
        assert.equal(ticket.provider, "other");
        let swaps = 0;
        const start = yield* Clock.currentTimeMillis;
        const swap = Effect.sync(() => {
          swaps += 1;
          return "applied" as const;
        });
        const change = yield* Effect.forkChild(
          Effect.result(audit.perform(account, "account.sign_in", swap))
        );
        yield* Deferred.await(poll);
        assert.deepEqual(yield* rows, [{ phase: "draining", outcome: null }]);
        assert.deepEqual(yield* exclusions, [{ account, provider: "*" }]);
        for (let i = 0; i < 4; i += 1) {
          assert.equal((yield* Effect.flip(admit)).reason, "capacity");
          assert.equal((yield* Effect.flip(other)).reason, "capacity");
          if (complete && i === 3) {
            yield* router.finish(ticket, { kind: "never_dispatched" });
          }
          yield* TestClock.adjust(complete ? 40 : 50);
        }
        const answer = yield* Fiber.join(change);
        assert.ok((yield* Clock.currentTimeMillis) - start <= drain.drainMs);
        if (complete) {
          assert.equal(answer._tag, "Success");
          assert.equal(swaps, 1);
        } else {
          assert.ok(
            answer._tag === "Failure" && answer.failure instanceof DrainTimeout
          );
          assert.equal(swaps, 0);
          assert.deepEqual(yield* rows, [
            { phase: "abandoned", outcome: "abandoned" },
          ]);
        }
        assert.deepEqual(yield* exclusions, []);
        assert.equal((yield* admit).account, account);
      }
    })
  );
});

test("recovery abandons draining work and quarantines pending or unconfirmed swaps", async () => {
  await run(
    Effect.gen(function* crashes() {
      for (const stage of ["draining", "pending", "sent"] as const) {
        const { admit, poll, audit, takeover, rows } = yield* setup;
        const entered = yield* Deferred.make<undefined>();
        const resume = yield* Deferred.make<undefined>();
        let sends = 0;
        if (stage === "draining") {
          yield* admit;
        }
        const swap = Effect.gen(function* external() {
          if (stage === "sent") {
            sends += 1;
          }
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(resume);
          return "applied" as const;
        });
        const work = yield* Effect.forkChild(
          Effect.result(audit.perform(account, "account.sign_in", swap))
        );
        yield* Deferred.await(stage === "draining" ? poll : entered);
        const successor = yield* takeover;
        yield* Deferred.succeed(resume, undefined);
        yield* TestClock.adjust(50);
        assert.equal((yield* Fiber.join(work))._tag, "Failure");
        assert.equal(sends, stage === "sent" ? 1 : 0);
        const abandoned = stage === "draining";
        assert.equal(yield* successor.isAvailable(account), abandoned);
        assert.deepEqual(
          yield* rows,
          abandoned
            ? [{ phase: "abandoned", outcome: "abandoned" }]
            : [{ phase: "pending", outcome: "uncertain" }]
        );
        assert.equal(
          yield* Effect.isFailure(
            audit.perform(account, "refresh", swap, {
              step: "commit",
              digest: "a".repeat(64),
            })
          ),
          true
        );
      }
    })
  );
});

test("only a matching refresh commit can skip a second drain and a crash preserves the claim", async () => {
  await run(
    Effect.gen(function* refresh() {
      for (const scenario of ["matching", "mismatch", "crash"] as const) {
        const { audit, rows, calls, exclusions, takeover, admit } =
          yield* setup;
        const digest = "a".repeat(64);
        let swaps = 0;
        const swap = Effect.sync(() => {
          swaps += 1;
          return "applied" as const;
        });
        yield* audit.perform(account, "refresh", swap, {
          step: "claim",
          digest,
        });
        assert.deepEqual(yield* rows, [{ phase: "claimed", outcome: null }]);
        assert.deepEqual(yield* exclusions, [{ account, provider: "*" }]);
        assert.equal((yield* Effect.flip(admit)).reason, "capacity");
        const before = calls();
        const commit = audit.perform(account, "refresh", swap, {
          step: "commit",
          digest: scenario === "mismatch" ? "b".repeat(64) : digest,
        });
        if (scenario === "crash") {
          const next = yield* takeover;
          assert.equal(yield* Effect.isFailure(commit), true);
          assert.equal(yield* next.isAvailable(account), false);
          assert.equal(swaps, 1);
          assert.deepEqual(yield* rows, [
            { phase: "claimed", outcome: "uncertain" },
          ]);
        } else {
          yield* commit;
          // One lock when matching, a fresh idle check otherwise.
          assert.equal(calls() - before, scenario === "matching" ? 1 : 2);
          assert.equal(swaps, 2);
          assert.deepEqual(yield* exclusions, []);
          assert.equal((yield* admit).account, account);
        }
      }
    })
  );
});

test("a disconnected claim abandons a drain but still records a pending swap", async () => {
  await run(
    Effect.gen(function* disconnect() {
      for (const pending of [false, true]) {
        const { audit, admit, poll, rows } = yield* setup;
        if (!pending) {
          yield* admit;
        }
        const peer = new AbortController();
        let swaps = 0;
        const swap = Effect.sync(() => {
          peer.abort();
          swaps += 1;
          return "applied" as const;
        });
        const work = yield* Effect.forkChild(
          Effect.result(
            audit.perform(
              account,
              "refresh",
              swap,
              {
                step: "claim",
                digest: "a".repeat(64),
              },
              peer.signal
            )
          )
        );
        if (!pending) {
          yield* Deferred.await(poll);
          peer.abort();
          yield* TestClock.adjust(50);
        }
        const result = yield* Fiber.join(work);
        assert.equal(result._tag, pending ? "Success" : "Failure");
        assert.equal(swaps, pending ? 1 : 0);
        assert.deepEqual(
          yield* rows,
          pending
            ? [{ phase: "claimed", outcome: null }]
            : [{ phase: "abandoned", outcome: "abandoned" }]
        );
      }
    })
  );
});

test("legacy open writes default to pending and the migrated journal accepts abandonment", async () => {
  await run(
    Effect.gen(function* migrate() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const pool = randomUUID();
      const first = yield* acquire(pool, randomUUID(), 60_000);
      yield* accountAudit(first);
      yield* sql`ALTER TABLE pool_account_audit DROP COLUMN phase, DROP COLUMN claim_digest, DROP COLUMN disconnect_actor,
      DROP CONSTRAINT pool_account_audit_outcome_check,
      ADD CONSTRAINT pool_account_audit_outcome_check CHECK(outcome IN ('applied','failed','uncertain','denied'))`;
      yield* sql`CREATE UNIQUE INDEX pool_account_unresolved ON pool_account_audit(pool,account)
        WHERE outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL)`;
      yield* sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation)
       VALUES (${randomUUID()},${pool},${first.generation},'legacy','refresh')`;
      yield* release(first);
      const next = yield* acquire(pool, randomUUID(), 60_000);
      yield* createRouteState;
      const audit = yield* accountAudit(next, {
        accounts: [account],
        drainMs: 100,
        liveHolds: () => Effect.succeed(0),
      });
      assert.equal(yield* audit.isAvailable("legacy"), false);
      const peer = new AbortController();
      peer.abort();
      const result = yield* Effect.flip(
        audit.perform(
          account,
          "refresh",
          Effect.die("unexpected swap"),
          {
            step: "claim",
            digest: "a".repeat(64),
          },
          peer.signal
        )
      );
      assert.ok(result instanceof DrainTimeout);
      assert.deepEqual(
        yield* sql`SELECT phase,outcome FROM pool_account_audit ORDER BY account`,
        [
          { phase: "pending", outcome: "uncertain" },
          { phase: "abandoned", outcome: "abandoned" },
        ]
      );
      assert.deepEqual(yield* sql`SELECT * FROM events_admin_outbox`, []);
    })
  );
});

test.each(["serialization failure", "deadlock"])(
  "a %s retries the fenced intent or poll without replaying the swap",
  async (failure) => {
    await run(
      Effect.gen(function* conflict() {
        const sql = yield* SqlClient.SqlClient;
        const abort =
          failure === "deadlock"
            ? sql`DO $$ BEGIN RAISE EXCEPTION 'retry' USING ERRCODE='40P01'; END $$`
            : sql`DO $$ BEGIN RAISE EXCEPTION 'retry' USING ERRCODE='40001'; END $$`;
        yield* sql`CREATE TEMP TABLE lock_attempts (n integer)`;
        for (const failAt of [1, 2]) {
          const { token, rows, drain } = yield* setup;
          let attempts = 0;
          let swaps = 0;
          const audit = yield* accountAudit(token, {
            ...drain,
            liveHolds: (lease, target) =>
              Effect.gen(function* lock() {
                const count = yield* countHolds(lease, target);
                attempts += 1;
                yield* sql`INSERT INTO lock_attempts VALUES(${attempts})`;
                if (attempts === failAt) {
                  yield* abort;
                }
                return count;
              }),
          });
          yield* audit.perform(
            account,
            "account.sign_in",
            Effect.sync(() => {
              swaps += 1;
              return "applied" as const;
            })
          );
          assert.equal(attempts, 3);
          assert.equal(swaps, 1);
          assert.deepEqual(yield* rows, [
            { phase: "pending", outcome: "applied" },
          ]);
          assert.deepEqual(yield* sql`SELECT n FROM lock_attempts ORDER BY n`, [
            { n: failAt === 1 ? 2 : 1 },
            { n: 3 },
          ]);
          yield* sql`DELETE FROM lock_attempts`;
        }
      })
    );
  }
);

test("only read committed can initialize a journal or authorize a vault swap", async () => {
  await run(
    Effect.gen(function* staleSnapshot() {
      const { audit, rows, token, drain } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      let swaps = 0;
      const swap = Effect.sync(() => {
        swaps += 1;
        return "applied" as const;
      });
      for (const isolation of [
        "repeatable read",
        "serializable",
        "read uncommitted",
      ]) {
        yield* sql`SELECT set_config('default_transaction_isolation', ${isolation}, false)`;
        assert.equal(yield* Effect.isFailure(accountAudit(token, drain)), true);
        assert.equal(
          yield* Effect.isFailure(
            audit.perform(account, "account.sign_in", swap)
          ),
          true
        );
        const [current] =
          yield* sql`SELECT current_setting('transaction_isolation') AS level`;
        assert.deepEqual(current, { level: isolation });
      }
      assert.equal(swaps, 0);
      assert.deepEqual(yield* rows, []);
    })
  );
});

test("a managed refresh needs its step, a standalone journal still accepts a plain rotation", async () => {
  await Effect.runPromise(
    Effect.gen(function* rotate() {
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      const journal = yield* accountAudit(token);
      yield* journal.perform(account, "refresh", Effect.succeed("applied"));
      const managed = yield* accountAudit(token, {
        accounts: [account],
        drainMs: 100,
        liveHolds: () => Effect.succeed(0),
      });
      assert.equal(
        yield* Effect.isFailure(
          managed.perform(account, "refresh", Effect.die("unexpected swap"))
        ),
        true
      );
    }).pipe(Effect.provide(postgres))
  );
});
