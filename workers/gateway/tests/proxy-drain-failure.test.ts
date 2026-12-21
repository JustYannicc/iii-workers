import assert from "node:assert/strict";

import { Effect, Fiber, Logger } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { AccountBlocked } from "../src/proxy/account-blocked.ts";
import { refusal } from "../src/routing/types.ts";
import { account, arrange, run } from "./proxy-drain-fixture.ts";

const claim = { step: "claim", digest: "a".repeat(64) } as const;
const commit = { ...claim, step: "commit" } as const;
const applied = Effect.succeed("applied" as const);

test.each(["reserve", "poll"])(
  "a routing refusal during %s blocks the swap and allows the next change",
  async (phase) => {
    await run(
      Effect.gen(function* refused() {
        const { token, drain, rows } = yield* arrange(false);
        let locks = 0;
        const audit = yield* accountAudit(token, {
          ...drain,
          liveHolds: () =>
            Effect.suspend(() => {
              locks += 1;
              return locks === (phase === "reserve" ? 1 : 2)
                ? Effect.fail(refusal("unavailable"))
                : Effect.succeed(0);
            }),
        });
        let swaps = 0;
        const change = audit.perform(
          account,
          "account.sign_in",
          Effect.sync(() => {
            swaps += 1;
            return "applied" as const;
          })
        );
        const error = yield* Effect.flip(change);
        assert.ok(error instanceof AccountBlocked);
        assert.equal(swaps, 0);
        assert.deepEqual(
          yield* rows,
          phase === "poll" ? [{ phase: "abandoned", outcome: "abandoned" }] : []
        );
        yield* change;
        assert.equal(swaps, 1);
      })
    );
  }
);

test("a crash during the second drain quarantines the original claim", async () => {
  await run(
    Effect.gen(function* recoverCommit() {
      const { token, drain, rows, audit, takeover } = yield* arrange(false);
      yield* audit.perform(account, "refresh", applied, claim);
      const busy = yield* accountAudit(token, {
        ...drain,
        liveHolds: () => Effect.succeed(1),
      });
      const waiting = yield* Effect.forkChild(
        busy.perform(account, "refresh", Effect.die("unexpected swap"), commit)
      );
      yield* TestClock.adjust(50);
      assert.deepEqual(yield* rows, [{ phase: "draining", outcome: null }]);
      const next = yield* takeover;
      yield* Fiber.interrupt(waiting);
      assert.equal(yield* next.isAvailable(account), false);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`SELECT phase,outcome,claim_digest FROM pool_account_audit WHERE pool=${token.pool}`,
        [{ phase: "claimed", outcome: "uncertain", claim_digest: claim.digest }]
      );
    })
  );
});

test.each(["denied", "failed", "uncertain"] as const)(
  "a %s refresh commit keeps the account uncertain",
  async (outcome) => {
    await run(
      Effect.gen(function* failedCommit() {
        const { audit, rows } = yield* arrange(false);
        yield* audit.perform(account, "refresh", applied, claim);
        const swap =
          outcome === "uncertain"
            ? Effect.fail("no reply")
            : Effect.succeed(outcome);
        yield* Effect.flip(audit.perform(account, "refresh", swap, commit));
        assert.deepEqual(yield* rows, [
          { phase: "pending", outcome: "uncertain" },
        ]);
        assert.equal(yield* audit.isAvailable(account), false);
      })
    );
  }
);

test.each(["transient", "persistent"])(
  "cleanup after a failed poll handles a %s database outage",
  async (outage) => {
    const warnings: unknown[] = [];
    let failuresReported = 0;
    const logger = Logger.layer([
      Logger.make(({ message, logLevel }) => {
        warnings.push([logLevel, message]);
      }),
    ]);
    await run(
      Effect.gen(function* cleanup() {
        const { token, drain, rows, takeover } = yield* arrange(false);
        const sql = yield* SqlClient.SqlClient;
        // Sequence increments survive rollback. Count attempts on the actual
        // abandon update, including the ones whose transaction aborts.
        yield* sql`CREATE SEQUENCE cleanup_attempt`;
        yield* sql`CREATE FUNCTION fail_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF nextval('cleanup_attempt') <= TG_ARGV[0]::integer THEN
              RAISE EXCEPTION 'private failure for %', OLD.account;
            END IF;
            RETURN NEW;
          END $$`;
        const failures =
          outage === "transient" ? sql.literal("1") : sql.literal("100");
        yield* sql`CREATE TRIGGER fail_abandon BEFORE UPDATE ON pool_account_audit
          FOR EACH ROW WHEN (NEW.phase='abandoned') EXECUTE FUNCTION fail_cleanup(${failures})`;
        let locks = 0;
        const audit = yield* accountAudit(token, {
          ...drain,
          onAbandonFailure: () => {
            failuresReported += 1;
          },
          liveHolds: () =>
            Effect.suspend(() => {
              locks += 1;
              return locks === 2
                ? Effect.fail(refusal("unavailable"))
                : Effect.succeed(0);
            }),
        });
        const operation = audit.perform(
          account,
          "account.sign_in",
          Effect.die("unexpected swap")
        );
        const result = yield* Effect.forkChild(Effect.flip(operation));
        yield* TestClock.adjust(50);
        assert.ok((yield* Fiber.join(result)) instanceof AccountBlocked);
        assert.equal(locks, 2);
        const [count] =
          yield* sql`SELECT last_value::integer AS attempts FROM cleanup_attempt`;
        assert.equal(failuresReported, outage === "persistent" ? 1 : 0);
        if (outage === "persistent") {
          assert.deepEqual(count, { attempts: 3 });
          assert.deepEqual(warnings, [["Warn", ["drain_abandon_failed"]]]);
          assert.deepEqual(yield* rows, [{ phase: "draining", outcome: null }]);
          yield* sql`DROP TRIGGER fail_abandon ON pool_account_audit`;
          yield* takeover;
        } else {
          assert.deepEqual(count, { attempts: 2 });
          assert.deepEqual(warnings, []);
        }
        assert.deepEqual(yield* rows, [
          { phase: "abandoned", outcome: "abandoned" },
        ]);
      }).pipe(Effect.provide(logger))
    );
  }
);
