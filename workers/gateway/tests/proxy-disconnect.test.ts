import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { AccountBlocked } from "../src/proxy/account-blocked.ts";
import { account, arrange, run } from "./proxy-drain-fixture.ts";

const actor = randomUUID();
const applied = Effect.succeed("applied" as const);
const work = () => {
  const recorded: string[] = [];
  const cuts: string[] = [];
  const request = {
    account,
    actor,
    stopping: () => false,
    pending: Effect.succeed(false),
    cut: () => {
      cuts.push(account);
    },
    forget: Effect.void,
    clear: Effect.void,
    record: (who: string) =>
      Effect.sync(() => {
        recorded.push(who);
      }),
  };
  return { request, recorded, cuts };
};

test("a timed-out disconnect keeps routing closed until a confirmed new sign-in", async () => {
  await run(
    Effect.gen(function* cutoff() {
      const { request, recorded, cuts } = work();
      const { admit, audit, router, principal, drain, exclusions, poll } =
        yield* arrange(false);
      const ticket = yield* admit;
      const clearing = yield* Effect.forkChild(
        audit.disconnect({ ...request, clear: Effect.die("live ticket") })
      );
      yield* Deferred.await(poll);
      assert.deepEqual(cuts, [account]);
      assert.equal(
        (yield* Effect.flip(router.checkDispatch(ticket, principal, "version")))
          .reason,
        "capacity"
      );
      yield* TestClock.adjust(drain.drainMs);
      assert.equal(yield* Fiber.join(clearing), "disconnecting");
      assert.equal(yield* audit.isAvailable(account), false);
      // No renewal starts on a held slot, whoever asks: a request, an
      // observer or the scheduled inventory pass all claim through here.
      yield* Effect.flip(
        audit.perform(account, "refresh", applied, {
          step: "claim",
          digest: "c".repeat(64),
        })
      );
      yield* router.finish(ticket, { kind: "never_dispatched" });
      yield* Effect.flip(audit.perform(account, "account.sign_in", applied));
      // Another administrator finishes the hold: the journal still names
      // who started it, and tells the caller it finished someone else's.
      const other = randomUUID();
      assert.equal(
        yield* audit.disconnect({ ...request, actor: other }),
        "completed"
      );
      assert.deepEqual(recorded, [actor]);
      // A repeat by either of them changes nothing and records nothing.
      for (const who of [other, actor]) {
        assert.equal(
          yield* audit.disconnect({
            ...request,
            actor: who,
            clear: Effect.die("second clear"),
          }),
          "disconnected"
        );
      }
      assert.deepEqual(recorded, [actor]);
      assert.deepEqual(yield* exclusions, [{ account, provider: "*" }]);
      yield* Effect.flip(
        audit.perform(account, "account.sign_in", Effect.succeed("failed"))
      );
      assert.deepEqual(yield* exclusions, [{ account, provider: "*" }]);
      yield* audit.perform(
        account,
        "account.sign_in",
        applied,
        undefined,
        undefined,
        true
      );
      assert.deepEqual(yield* exclusions, []);
      assert.equal((yield* admit).account, account);
    })
  );
});

test.each(["claim", "uncertain"])(
  "a hold takes over a prior %s at once, and only readback and audit commit release it",
  async (prior) => {
    await run(
      Effect.gen(function* quarantined() {
        const { request, recorded } = work();
        const { audit, exclusions, token } = yield* arrange(false);
        const sql = yield* SqlClient.SqlClient;
        const digest = "a".repeat(64);
        yield* prior === "claim"
          ? audit.perform(account, "refresh", applied, {
              step: "claim",
              digest,
            })
          : Effect.flip(
              audit.perform(account, "account.sign_in", Effect.fail("lost"))
            );
        assert.equal(
          yield* audit.disconnect({
            ...request,
            clear: Effect.fail("unconfirmed"),
          }),
          "disconnecting"
        );
        assert.equal(
          yield* audit.disconnect({
            ...request,
            record: () => Effect.fail("offline"),
          }),
          "disconnecting"
        );
        const history = sql`SELECT phase,outcome,reconciled_at IS NOT NULL AS reconciled FROM pool_account_audit
    WHERE pool=${token.pool} AND account=${account} AND operation<>'account.retire'`;
        // One open row per slot: the hold reconciled the prior change in the
        // transaction that created it, and excludes the slot from then on.
        assert.deepEqual(yield* history, [
          {
            phase: prior === "claim" ? "claimed" : "pending",
            outcome: "uncertain",
            reconciled: true,
          },
        ]);
        yield* Effect.flip(
          audit.perform(account, "refresh", applied, { step: "commit", digest })
        );
        assert.deepEqual(recorded, []);
        assert.deepEqual(yield* exclusions, [{ account, provider: "*" }]);
        assert.equal(yield* audit.disconnect(request), "disconnected");
        assert.deepEqual(yield* history, [
          {
            phase: prior === "claim" ? "claimed" : "pending",
            outcome: "uncertain",
            reconciled: true,
          },
        ]);
        assert.deepEqual(
          yield* sql`SELECT outcome FROM events_admin_outbox WHERE operation='account.retire'`,
          [{ outcome: "applied" }]
        );
        assert.deepEqual(recorded, [actor]);
        // The hold is gone and the slot is empty: no request can use it.
        assert.equal(yield* audit.available(account), "disconnected");
        assert.equal(yield* audit.isAvailable(account), false);
      })
    );
  }
);

test("the journal never abandons a disconnect when the owner stops", async () => {
  await run(
    Effect.gen(function* replace() {
      const { request } = work();
      const { audit, takeover, rows } = yield* arrange(false);
      yield* Effect.flip(
        audit.disconnect({ ...request, stopping: () => true })
      );
      assert.deepEqual(yield* rows, []);
      yield* Effect.exit(
        audit.disconnect({ ...request, forget: Effect.interrupt })
      );
      const successor = yield* takeover;
      assert.equal(yield* successor.isAvailable(account), false);
      assert.deepEqual(yield* rows, [
        { phase: "disconnecting", outcome: null },
      ]);
    })
  );
});

test.each([
  [
    "a check coupling phase with the actor",
    `ALTER TABLE pool_account_audit DROP CONSTRAINT pool_account_audit_phase_check,
      ADD CONSTRAINT pool_account_audit_phase_check CHECK (
        (phase IN ('draining','pending','claimed','abandoned') AND disconnect_actor IS NULL) OR
        (phase IN ('disconnecting','disconnected','superseded') AND disconnect_actor IS NOT NULL))`,
  ],
  [
    "an index on the disconnect phase",
    "CREATE UNIQUE INDEX pool_account_disconnect ON pool_account_audit(pool,account) WHERE phase='disconnecting'",
  ],
])(
  "a journal with %s, left by neither release, refuses to start",
  async (_leftover, ddl) => {
    await run(
      Effect.gen(function* unreleasedJournal() {
        const { takeover } = yield* arrange(false);
        const sql = yield* SqlClient.SqlClient;
        yield* sql.unsafe(ddl);
        const refused = yield* Effect.flip(takeover);
        assert.ok(refused instanceof AccountBlocked);
      })
    );
  }
);

test("work after the hold that outlives the caller's deadline answers disconnecting", async () => {
  await run(
    Effect.gen(function* stalled() {
      const { request, recorded } = work();
      const { audit, exclusions } = yield* arrange(false);
      const forgetting = yield* Deferred.make<undefined>();
      const clearing = yield* Effect.forkChild(
        audit.disconnect?.({
          ...request,
          forget: Deferred.succeed(forgetting, undefined).pipe(
            Effect.andThen(Effect.never)
          ),
          deadline: performance.now() + 60_000,
        }) ?? Effect.die("no disconnect")
      );
      // The hold is written and the forget is stuck before time moves.
      yield* Deferred.await(forgetting);
      yield* TestClock.adjust(120_000);
      assert.equal(yield* Fiber.join(clearing), "disconnecting");
      // Routing stays stopped, nothing was recorded as done, and the next
      // disconnect finishes it.
      assert.deepEqual(yield* exclusions, [{ account, provider: "*" }]);
      assert.deepEqual(recorded, []);
      assert.equal(yield* audit.disconnect?.(request), "disconnected");
      assert.deepEqual(recorded, [actor]);
    })
  );
});

test("the confirming transaction finishes past the caller's deadline and is answered as done", async () => {
  await run(
    Effect.gen(function* confirming() {
      const { request } = work();
      const { audit } = yield* arrange(false);
      const recording = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      const recorded: string[] = [];
      const clearing = yield* Effect.forkChild(
        audit.disconnect?.({
          ...request,
          // The clear is done; the journal's own record is still being
          // written when the deadline passes.
          record: (who: string) =>
            Deferred.succeed(recording, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(
                Effect.sync(() => {
                  recorded.push(who);
                })
              )
            ),
          deadline: performance.now() + 60_000,
        }) ?? Effect.die("no disconnect")
      );
      yield* Deferred.await(recording);
      yield* TestClock.adjust(120_000);
      yield* Deferred.succeed(release, undefined);
      assert.equal(yield* Fiber.join(clearing), "disconnected");
      assert.deepEqual(recorded, [actor]);
    })
  );
});
