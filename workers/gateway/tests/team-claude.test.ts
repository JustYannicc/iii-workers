import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Effect, Fiber, Logger, References } from "effect";
import { SqlClient } from "effect/sql";
import { test, vi } from "vitest";

import * as dispatch from "../src/team/dispatch.ts";
import { socketDoor } from "../src/team/managed.ts";
import { opus, route, sonnet } from "./claude-routes.ts";
import { header, proxy, send } from "./team-claude-proxy.ts";
import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const managedConfig = (dir: string, accounts: string[]) => ({
  ...configFor(dir),
  ttlMs: 30_000,
  renewMs: 5000,
  pauseMs: 10_000,
  accounts,
  slots: accounts.map((account) => ({
    account,
    provider: "claude",
    service: false,
    inactive: false,
  })),
});

const expected = (account: string) =>
  route(sonnet, account, [])
    .windows.map((w) => w.bucket)
    .filter((b) => b !== `${account}-seven_day_opus`)
    .toSorted();

test("managed retry replaces caller headers with the checked observation only on last resort", async () => {
  const marker = randomBytes(32).toString("hex");
  const logs: unknown[] = [];
  const logger = Logger.make(({ message, fiber }) => {
    logs.push([
      message,
      fiber.getRef(References.CurrentLogAnnotations),
      fiber.getRef(References.CurrentLogSpans),
    ]);
  });
  await Effect.runPromise(
    Effect.gen(function* verify() {
      const dir = yield* directory;
      const config = managedConfig(dir, ["one", "two"]);
      const { calls, proofs } = yield* proxy(config);
      const active = yield* owner(config, yield* vaultFixture, 1);
      assert.equal(active.status.claudeFallbackObserved, undefined);
      const socket = `${dir}/models`;
      const failed = yield* socketDoor(socket, accepting).open(active.door);
      const success = yield* Effect.raceFirst(
        send(socket, "alias", marker),
        failed
      );
      const refusal = yield* Effect.raceFirst(
        send(socket, opus, marker),
        failed
      );
      assert.equal(success.status, 200);
      assert.equal(refusal.status, 429);
      assert.equal(active.status.claudeFallbackObserved, true);
      assert.deepEqual(
        calls,
        ["two", "one"].map((account) => ({
          account,
          matches: true,
          buckets: expected(account),
        }))
      );
      assert.equal(proofs.length, 1);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`SELECT e->>'bucket' AS bucket FROM gateway_route_state,
      jsonb_array_elements(body::jsonb->'settled') e ORDER BY bucket`,
        expected("one").map((bucket) => ({ bucket }))
      );
      const stored = sql`SELECT body AS data FROM gateway_route_state
      UNION ALL SELECT row_to_json(o)::text FROM gateway_outbox o
      UNION ALL SELECT row_to_json(a)::text FROM gateway_policy_audit a
      UNION ALL SELECT row_to_json(j)::text FROM pool_account_audit j
      UNION ALL SELECT row_to_json(l)::text FROM ledger_attempts l`;
      const pending = yield* stored;
      yield* active.scheduler.adjust(1000);
      yield* sql`SELECT delivery FROM gateway_outbox`.pipe(
        Effect.repeat({ while: (rows) => rows.length > 0 })
      );
      const output = JSON.stringify([
        success,
        refusal,
        pending,
        yield* stored,
        logs,
      ]).toLowerCase();
      for (const value of [
        header,
        marker,
        "claudefallbackobserved",
        ...proofs,
      ]) {
        assert.ok(!output.includes(value));
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(postgres),
      Effect.provideService(References.CurrentLoggers, new Set([logger])),
      Effect.timeout(10_000)
    )
  );
});

test.each([false, true])(
  "fallback requires continuous confirmation through preflight (managed pause enabled %s)",
  async (enabled) => {
    const observed = vi.spyOn(dispatch, "authorization");
    try {
      await Effect.runPromise(
        Effect.gen(function* invalidated() {
          const dir = yield* directory;
          const config = {
            ...configFor(dir),
            ttlMs: 30_000,
            renewMs: 5000,
            pauseMs: enabled ? 10_000 : 0,
            slots: [
              {
                account: "one",
                provider: "claude",
                service: false,
                inactive: false,
              },
            ],
          };
          const inventory = Promise.withResolvers<() => void>();
          let checking: (() => boolean) | undefined;
          const { calls } = yield* proxy(config, (reply) => {
            if (checking?.() === true) {
              inventory.resolve(reply);
            } else {
              reply();
            }
          });
          const active = yield* owner(config, yield* vaultFixture, 1);
          const services = observed.mock.calls[0]?.[0];
          assert.ok(services);
          const decisions = vi.spyOn(services.router, "checkDispatch");
          active.slowAccess();
          checking = () => decisions.mock.calls.length > 0;
          const socket = `${dir}/models`;
          const failed = yield* socketDoor(socket, accepting).open(active.door);
          const pending = yield* Effect.forkChild(
            Effect.raceFirst(send(socket, sonnet, "caller"), failed)
          );
          const resume = yield* Effect.promise(
            async () => await inventory.promise
          );
          checking = undefined;
          if (enabled) {
            yield* active.elapsed.adjust(10_000);
            assert.equal(services.fresh(), false);
            const wait = services.waitForConfirmation;
            assert.ok(wait);
            const parked = yield* Effect.forkChild(Effect.promise(wait), {
              startImmediately: true,
            });
            yield* active.scheduler.adjust(5000);
            assert.equal(yield* Fiber.join(parked), true);
            assert.equal(services.fresh(), true);
            assert.equal(services.proxy.completedPauses?.(), 1);
          }
          resume();
          const response = yield* Fiber.join(pending);
          assert.equal(decisions.mock.calls.length, 1);
          assert.equal(response.status, 503);
          assert.deepEqual(calls, []);
          assert.equal(active.status.claudeFallbackObserved, undefined);
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(
            yield* sql`SELECT body::jsonb->'active' AS active, body::jsonb->'settled' AS settled FROM gateway_route_state`,
            [{ active: [], settled: [] }]
          );
          yield* Fiber.interrupt(active.service);
        }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
      );
    } finally {
      vi.restoreAllMocks();
    }
  }
);

test.each(["ordinary", "fallback"] as const)(
  "a managed %s 429 retries on the reopened ordinary slot without a proof",
  async (first) => {
    await Effect.runPromise(
      Effect.gen(function* retry() {
        const dir = yield* directory;
        const config = managedConfig(dir, ["one", "two"]);
        const { calls, proofs } = yield* proxy(config, undefined, first);
        const active = yield* owner(config, yield* vaultFixture, 1);
        const socket = `${dir}/models`;
        const failed = yield* socketDoor(socket, accepting).open(active.door);
        const result = yield* Effect.raceFirst(
          send(socket, "alias", "caller"),
          failed
        );
        assert.equal(result.status, 200);
        const fallback = first === "fallback";
        assert.deepEqual(calls, [
          { account: "one", matches: true, buckets: expected("one") },
          { account: "two", matches: true, buckets: expected("two") },
        ]);
        assert.equal(proofs.length, fallback ? 1 : 0);
        assert.equal(
          active.status.claudeFallbackObserved,
          fallback ? true : undefined
        );
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
    );
  }
);

// A last resort is no ordinary choice to repeat, not even for free.
test.each([
  { first: "ordinary", status: 200, accounts: ["one", "two"] },
  { first: "fallback", status: 503, accounts: ["one"] },
] as const)(
  "a request that never left moves on from an ordinary choice only ($first)",
  async ({ first, status, accounts }) => {
    await Effect.runPromise(
      Effect.gen(function* unsent() {
        const dir = yield* directory;
        const config = managedConfig(dir, ["one", "two"]);
        const { calls } = yield* proxy(config, undefined, first, {
          status: 503,
          headers: { "x-pool-unsent": "1" },
        });
        const active = yield* owner(config, yield* vaultFixture, 1);
        const socket = `${dir}/models`;
        const failed = yield* socketDoor(socket, accepting).open(active.door);
        const result = yield* Effect.raceFirst(
          send(socket, "alias", "caller"),
          failed
        );
        assert.equal(result.status, status);
        assert.deepEqual(
          calls.map(({ account }) => account),
          accounts
        );
        const sql = yield* SqlClient.SqlClient;
        const [state] = yield* sql<{
          active: number;
        }>`SELECT jsonb_array_length(body::jsonb->'active') AS active
          FROM gateway_route_state`;
        assert.equal(state?.active, 0);
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
    );
  }
);

test("the first request can use a last resort when every private Fable week is empty", async () => {
  await Effect.runPromise(
    Effect.gen(function* depleted() {
      const dir = yield* directory;
      const config = managedConfig(dir, ["one", "two"]);
      const { calls, proofs } = yield* proxy(config, undefined, "fable_empty");
      const active = yield* owner(config, yield* vaultFixture, 1);
      const socket = `${dir}/models`;
      const failed = yield* socketDoor(socket, accepting).open(active.door);
      const ask = (model: string) =>
        Effect.raceFirst(send(socket, model, "caller"), failed);
      const refusal = yield* ask("claude-fable-5-2");
      assert.equal(refusal.status, 429);
      assert.match(refusal.body, /capacity/u);
      assert.equal(calls.length, 0);
      for (const model of [sonnet, opus]) {
        const reply = yield* ask(model);
        assert.equal(reply.status, 200);
        assert.doesNotMatch(
          JSON.stringify(reply),
          /seven_day|fallback|one-|two-/iu
        );
        assert.equal(calls.at(-1)?.matches, true);
        assert.doesNotMatch(JSON.stringify(calls.at(-1)?.buckets), /fable/u);
      }
      assert.equal(proofs.length, 2);
      assert.equal(active.status.claudeFallbackObserved, true);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a replacement proxy reporting only the week gets one provider refusal before cooldown", async () => {
  await Effect.runPromise(
    Effect.gen(function* replaced() {
      const dir = yield* directory;
      const config = managedConfig(dir, ["one"]);
      const { calls } = yield* proxy(config, undefined, "weekly_only");
      const active = yield* owner(config, yield* vaultFixture, 1);
      const socket = `${dir}/models`;
      const failed = yield* socketDoor(socket, accepting).open(active.door);
      const ask = () =>
        Effect.raceFirst(send(socket, sonnet, "caller"), failed);
      const before = Date.now();
      assert.equal((yield* ask()).status, 429);
      assert.deepEqual(calls, [
        { account: "one", matches: true, buckets: ["one-seven_day"] },
      ]);
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{
        cooldowns: readonly { account: string; retryAt: number }[];
      }>`SELECT body::jsonb->'cooldowns' AS cooldowns FROM gateway_route_state`;
      assert.ok(row);
      assert.deepEqual(
        row.cooldowns.map((c) => c.account),
        ["one"]
      );
      const [cooldown] = row.cooldowns;
      assert.ok(cooldown && cooldown.retryAt >= before + 60_000);
      assert.equal((yield* ask()).status, 429);
      assert.equal(calls.length, 1);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
