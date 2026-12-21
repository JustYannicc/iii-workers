import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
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
