import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { acquire } from "iii-effect-adapters/generation";
import { test } from "vitest";

import type { TeamConfig } from "../src/team/config.ts";
import { inventoryDeadlineMs } from "../src/team/dispatch-attempt.ts";
import { parseInference } from "../src/team/request.ts";
import { route } from "./team-dispatch-fixture.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

test("the managed read gives the Go inventory budget one second for delivery", () => {
  const source = readFileSync(
    new URL("../../../examples/cliproxy/inventory.go", import.meta.url),
    "utf-8"
  );
  const match =
    /^var inventoryBudget = (?<seconds>\d+) \* time\.Second$/mu.exec(source);
  assert.ok(match);
  assert.equal(
    inventoryDeadlineMs,
    Number(match.groups?.seconds) * 1000 + 1000
  );
});

const inventory = (config: TeamConfig) =>
  Effect.gen(function* listen() {
    const reads = [
      Promise.withResolvers<ServerResponse>(),
      Promise.withResolvers<ServerResponse>(),
    ] as const;
    const calls = { reads: 0, sends: 0 };
    const server = createServer((req, res) => {
      req.resume();
      switch (req.url ?? "") {
        case "/vault-ready": {
          res.end(JSON.stringify(config.slots));
          break;
        }
        case "/accounting": {
          res.end("[]");
          break;
        }
        case "/inventory": {
          const read = reads[calls.reads];
          calls.reads += 1;
          assert.ok(read);
          read.resolve(res);
          break;
        }
        case "/v1/responses": {
          calls.sends += 1;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            '{"status":"completed","usage":{"input_tokens":1,"output_tokens":2}}'
          );
          break;
        }
        default: {
          assert.fail("unexpected proxy request");
        }
      }
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
    );
    server.listen(config.proxySocket);
    yield* Effect.promise(async () => {
      await once(server, "listening");
    });
    return { calls, reads };
  });

const answer = (res: ServerResponse, age: number) => {
  const observedAt = Date.now() - age;
  res.end(
    JSON.stringify([
      {
        ...route,
        observedAt,
        windows: route.windows.map((w) => ({
          ...w,
          observedAt,
          resetAt: observedAt + 60_000,
        })),
      },
    ])
  );
};

const start = (maxQueue = 2) =>
  Effect.gen(function* begin() {
    const config = { ...configFor(yield* directory), maxQueue };
    const proxy = yield* inventory(config);
    const active = yield* owner(config, yield* vaultFixture, 1);
    const { signal } = new AbortController();
    const session = yield* Effect.promise(
      async () => await active.door.authorize(accessKey(), signal)
    );
    const input = parseInference(
      "/v1/responses",
      Buffer.from(JSON.stringify({ model: route.model })),
      false
    );
    assert.ok(input);

    return { active, proxy, session, input, signal, config };
  });

// Advance the managed owner's timers only after each HTTP request arrives.
// Its wall clock still checks real observation times and lease expiry.
test.each([
  { waits: [12_000, 19_000], status: 200 },
  { waits: [19_000, 12_000], status: 200 },
  { waits: [20_999, 20_999], status: 200 },
  { waits: [21_000], status: 503 },
  { waits: [20_999, 21_000], status: 503 },
  { waits: [12_000, 19_000], status: 503, stale: true },
])(
  "team inventory waits $waits return $status",
  async ({ waits, status, stale }) => {
    await Effect.runPromise(
      Effect.gen(function* dispatch() {
        const { active, proxy, session, input, signal } = yield* start();
        const result = session.dispatch(input, {
          signal,
          write: async () => {
            await Promise.resolve();
          },
        });
        for (const [index, wait] of waits.entries()) {
          const read = proxy.reads[index];
          assert.ok(read);
          const response = yield* Effect.promise(
            async () =>
              await Promise.race([
                read.promise,
                result.then(() => assert.fail("early refusal")),
              ])
          );
          const closed = once(response, "close");
          yield* active.elapsed.adjust(500);
          yield* active.scheduler.adjust(wait);
          if (wait === 21_000) {
            yield* Effect.promise(async () => {
              await closed;
            });
            assert.equal(response.writableEnded, false);
          } else {
            answer(response, stale === true && index === 1 ? 61_000 : 100);
          }
        }
        const refusal = yield* Effect.promise(async () => await result);
        assert.equal(refusal?.status ?? 200, status);
        if (status === 503) {
          assert.deepEqual(refusal, {
            status,
            code: "inventory_unavailable",
            retryAfterSeconds: 5,
          });
        }
        assert.deepEqual(proxy.calls, {
          reads: waits.length,
          sends: status === 200 ? 1 : 0,
        });
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(
          yield* sql`SELECT body::jsonb->'active' AS holds FROM gateway_route_state`,
          [{ holds: [] }]
        );
        if (status === 503) {
          const failures =
            yield* sql`SELECT turn->>'status' AS status, turn->'input' AS input, turn->'output' AS output, turn->'actualUsd' AS cost FROM gateway_outbox
          UNION ALL SELECT turn->>'status', turn->'input', turn->'output', turn->'actualUsd' FROM ledger_attempts`;
          assert.deepEqual(
            failures,
            waits.length === 1
              ? []
              : [{ status: "failed", input: 0, output: 0, cost: 0 }]
          );
        }
        assert.equal(
          yield* Effect.promise(
            async () => await active.door.health("/readyz")
          ),
          true
        );
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);

test.each(["drain", "takeover"])(
  "a %s during shared inventory leaves no spend or ticket",
  async (stop) => {
    await Effect.runPromise(
      Effect.gen(function* interrupt() {
        const { active, proxy, session, input, signal, config } =
          yield* start();
        const result = session.dispatch(input, {
          signal,
          write: async () => {
            await Promise.resolve();
            assert.fail("unexpected send");
          },
        });
        const pending = result.then((r) => r?.status).catch(() => "closed");
        const read = yield* Effect.promise(
          async () => await proxy.reads[0].promise
        );
        const sql = yield* SqlClient.SqlClient;
        if (stop === "drain") {
          const closed = once(read, "close");
          active.service.interruptUnsafe();
          yield* Effect.yieldNow.pipe(
            Effect.repeat({ while: () => !active.status.draining })
          );
          yield* active.scheduler.adjust(3999);
          assert.equal(read.destroyed, false);
          yield* active.scheduler.adjust(1);
          yield* Effect.promise(async () => {
            await closed;
          });
          assert.equal(
            yield* Effect.promise(async () => await pending),
            "closed"
          );
          yield* active.stopped;
        } else {
          yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp()`;
          const next = yield* acquire(config.pool, randomUUID(), config.ttlMs);
          assert.equal(next.generation, 2);
          answer(read, 100);
          assert.equal(yield* Effect.promise(async () => await pending), 503);
        }
        assert.deepEqual(proxy.calls, { reads: 1, sends: 0 });
        assert.deepEqual(
          yield* sql`SELECT body::jsonb->'active' AS holds FROM gateway_route_state`,
          [{ holds: [] }]
        );
        assert.deepEqual(
          yield* sql`SELECT 1 FROM gateway_outbox UNION ALL SELECT 1 FROM ledger_attempts`,
          []
        );
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);

test("overflow shares the pending read but stops attributing at ten seconds", async () => {
  await Effect.runPromise(
    Effect.gen(function* full() {
      const { active, proxy, session, input } = yield* start(1);
      const occupied = new AbortController();
      const submit = async (signal: AbortSignal) =>
        await session.dispatch(input, {
          signal,
          write: async () => {
            await Promise.resolve();
          },
        });
      const callers = Array.from(
        { length: 3 },
        async () => await submit(occupied.signal)
      );
      const read = yield* Effect.promise(
        async () => await proxy.reads[0].promise
      );
      const attribution = (until: number) =>
        waitFor("denial inventory deadline", () =>
          active.scheduler.stateUnsafe().sleeps.some(([at]) => at === until)
        );
      yield* attribution(10_000);
      yield* active.scheduler.adjust(3000);
      const late = submit(new AbortController().signal);
      yield* attribution(13_000);
      yield* active.scheduler.adjust(7000);
      const early = yield* Effect.promise(
        async () => await Promise.race(callers)
      );
      assert.equal(early?.status, 429);
      assert.equal(read.destroyed, false);
      const sql = yield* SqlClient.SqlClient;
      const denials = sql`SELECT turn->>'status' AS status, turn->'actualUsd' AS cost FROM gateway_outbox
    UNION ALL SELECT turn->>'status', turn->'actualUsd' FROM ledger_attempts`;
      assert.deepEqual(yield* denials, []);
      occupied.abort();
      yield* Effect.promise(async () => {
        await Promise.allSettled(callers);
      });
      yield* active.scheduler.adjust(2000);
      answer(read, 100);
      assert.equal(
        (yield* Effect.promise(async () => await late))?.status,
        429
      );
      assert.deepEqual(yield* denials, [{ status: "failed", cost: 0 }]);
      assert.deepEqual(proxy.calls, { reads: 1, sends: 0 });
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
