import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { fenced } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { DrainTimeout, RefreshDrain } from "../src/proxy/account-drain.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { activeDispatches } from "../src/team/dispatch-attempt.ts";
import { claim, fixture, refusal } from "./final-drain-fixture.ts";
import { arrange, run } from "./proxy-drain-fixture.ts";
import { postgres } from "./team-postgres.ts";
import { envelope, post } from "./team-vault-fixture.ts";

const refused = (reply: Effect.Success<ReturnType<typeof claim>>) => {
  assert.equal(reply.status, 409);
  assert.equal(reply.body, refusal);
  assert.equal(reply.id, undefined);
};

const wait = <Value>(promise: Promise<Value>) =>
  Effect.promise(async () => await promise).pipe(Effect.timeout(3000));

test.each(["blocked", "live"])(
  "a final retry settles one %s attempt without replay",
  async (mode) => {
    await Effect.runPromise(
      Effect.gen(function* prove() {
        const {
          config,
          token,
          provider,
          send,
          blocked,
          vault,
          outbox,
          faults,
        } = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const held = (account: string) =>
          fenced(token, liveHolds(token, account));
        const isBlocked = mode === "blocked";
        const result = send("one", isBlocked);
        yield* wait(provider.arrived);
        const first = provider.pending.get("one");
        assert.ok(first);
        if (isBlocked) {
          const sent = once(first, "finish");
          first.writeHead(200, { "content-type": "application/json" });
          first.end(JSON.stringify({ answer: "x".repeat(256 * 1024) }));
          yield* wait(sent);
          yield* wait(blocked);
        }
        const other = send("two");
        yield* wait(provider.second);
        const [pending] = yield* sql<{
          delivery: string;
        }>`SELECT delivery FROM gateway_outbox WHERE NOT ready AND turn->>'model'='one'`;
        assert.ok(pending);
        const current = vault.current();
        refused(yield* claim(config, current, randomUUID()));
        assert.equal(yield* held("one"), 1);
        assert.equal(yield* held("two"), 1);
        const timeout = yield* claim(config, current);
        assert.equal(timeout.status, 409);
        assert.equal(timeout.body, refusal);
        assert.ok(timeout.id !== undefined);
        assert.equal(yield* held("one"), 1);
        assert.equal(vault.swaps(), 0);
        refused(yield* claim(config, current, timeout.id, "two"));
        refused(yield* claim(config, envelope(), timeout.id));
        assert.equal(
          (yield* claim(config, current, timeout.id, "one", "commit")).status,
          403
        );
        assert.equal(yield* held("one"), 1);
        const retry = yield* claim(config, current, timeout.id);
        assert.equal(retry.status, 200);
        assert.equal(yield* wait(result), isBlocked ? 0 : 502);
        assert.equal(yield* held("one"), 0);
        assert.equal(yield* held("two"), 1);
        assert.equal(
          yield* post(
            config,
            { expected: retry.value, value: envelope() },
            "commit"
          ),
          200
        );
        refused(yield* claim(config, current, timeout.id));
        assert.equal(vault.swaps(), 2);
        assert.equal(yield* outbox.flush, 1);
        assert.equal(yield* outbox.flush, 0);
        assert.deepEqual(
          yield* sql`SELECT delivery,turn->>'status' AS status,turn->>'input' AS input,turn->>'output' AS output FROM ledger_attempts`,
          [
            {
              delivery: pending.delivery,
              status: "interrupted",
              input: null,
              output: null,
            },
          ]
        );
        const second = provider.pending.get("two");
        assert.ok(second);
        second.writeHead(200, { "content-type": "application/json" });
        second.end(
          '{"status":"completed","usage":{"input_tokens":1,"output_tokens":2}}'
        );
        assert.equal(yield* wait(other), 200);
        assert.equal(yield* held("two"), 0);
        assert.equal(yield* outbox.flush, 1);
        assert.deepEqual(yield* sql`SELECT delivery FROM gateway_outbox`, []);
        assert.deepEqual(provider.calls, ["one", "two"]);
        assert.deepEqual(faults, []);
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(12_000))
    );
  }
);

test("a permit returning after the drain starts cannot escape the retry", async () => {
  await Effect.runPromise(
    Effect.gen(function* delayedPermit() {
      const { router, config, send, provider, token, vault } = yield* fixture;
      const checked = yield* Deferred.make<undefined>();
      const resume = yield* Deferred.make<undefined>();
      const permit = router.checkDispatch;
      router.checkDispatch = (...args) =>
        permit(...args).pipe(
          Effect.tap(() => Deferred.succeed(checked, undefined)),
          Effect.tap(() => Deferred.await(resume))
        );
      const result = send("one");
      yield* Deferred.await(checked);
      const current = vault.current();
      const timeout = yield* claim(config, current);
      assert.ok(timeout.id !== undefined);
      yield* Deferred.succeed(resume, undefined);
      yield* wait(provider.arrived);
      const retry = yield* claim(config, current, timeout.id);
      assert.equal(retry.status, 200);
      assert.equal(yield* wait(result), 502);
      assert.equal(yield* fenced(token, liveHolds(token, "one")), 0);
      assert.deepEqual(provider.calls, ["one"]);
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(12_000))
  );
});

test("only the next claim in the same runtime can use its timeout", async () => {
  await Effect.runPromise(
    Effect.gen(function* takeover() {
      const { provider, config, send, vault, next } = yield* fixture;
      const first = send("one");
      yield* wait(provider.arrived);
      const current = vault.current();
      const ignored = yield* claim(config, current);
      assert.ok(ignored.id !== undefined);
      const newer = yield* claim(config, current);
      assert.ok(newer.id !== undefined);
      assert.notEqual(ignored.id, newer.id);
      refused(yield* claim(config, current, ignored.id));
      assert.equal(vault.swaps(), 0);
      const successor = yield* next;
      yield* wait(first);
      refused(yield* claim(successor.config, current, newer.id));
      assert.equal(vault.swaps(), 0);
      const live = successor.send("one");
      yield* wait(provider.second);
      const own = yield* claim(successor.config, current);
      assert.ok(own.id !== undefined);
      assert.equal(
        (yield* claim(successor.config, current, own.id)).status,
        200
      );
      assert.equal(yield* wait(live), 502);
      assert.equal(vault.swaps(), 1);
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(12_000))
  );
});

test("an interrupt snapshot cannot reach a new ticket or a different runtime", () => {
  const active = activeDispatches();
  const ticket = {
    account: "one",
    model: "one",
    provider: "lab",
    id: randomUUID(),
    attempt: 1,
    peakStreams: 1,
  } as const;
  const old = active.track(ticket);
  const interrupt = active.snapshot("one");
  const later = active.track({ ...ticket, id: randomUUID() });
  const other = activeDispatches().track(ticket);
  interrupt();
  assert.equal(old.signal.aborted, true);
  assert.equal(later.signal.aborted, false);
  assert.equal(other.signal.aborted, false);
  old.release();
  later.release();
  other.release();
});

test.each([true, false])(
  "slow reservation counts only against an ordinary drain (refresh: %s)",
  async (refresh) => {
    await run(
      Effect.gen(function* prove() {
        const { token, drain, rows } = yield* arrange(false);
        let delayed = false;
        const journal = yield* accountAudit(token, {
          ...drain,
          liveHolds: () =>
            Effect.gen(function* lock() {
              if (!delayed) {
                delayed = true;
                yield* Effect.sleep(drain.drainMs);
              }
              return 1;
            }),
        });
        const swap = Effect.succeed("applied" as const);
        let offered = false;
        const task = refresh
          ? journal
              .perform("one", "refresh", swap, {
                step: "claim",
                digest: "a".repeat(64),
              })
              .pipe(
                Effect.provideService(RefreshDrain, {
                  reserved: Effect.void,
                  timedOut: () => {
                    offered = true;
                  },
                })
              )
          : journal.perform("one", "account.sign_in", swap);
        const change = yield* Effect.forkChild(Effect.flip(task));
        yield* TestClock.adjust(drain.drainMs);
        if (refresh) {
          yield* TestClock.adjust(drain.drainMs - 1);
          assert.deepEqual(yield* rows, [{ phase: "draining", outcome: null }]);
          assert.equal(offered, false);
          yield* TestClock.adjust(1);
        }
        assert.deepEqual(yield* rows, [
          { phase: "abandoned", outcome: "abandoned" },
        ]);
        assert.ok((yield* Fiber.join(change)) instanceof DrainTimeout);
        assert.equal(offered, refresh);
      })
    );
  }
);
