import "iii-effect/private";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { test, vi } from "vitest";

import type { TeamConfig } from "../src/team/config.ts";
import * as dispatch from "../src/team/dispatch.ts";
import { socketDoor } from "../src/team/managed.ts";
import { responseOf } from "./relay-fixtures.ts";
import { route } from "./team-dispatch-fixture.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const path = "/v1/responses";
const send = (socketPath: string, model: string) =>
  Effect.promise(async (signal) => {
    const req = request({
      socketPath,
      method: "POST",
      path,
      signal,
      headers: {
        authorization: `Bearer ${accessKey()}`,
        "content-type": "application/json",
      },
    });
    const response = responseOf(req);
    req.end(JSON.stringify({ model, input: "hello" }));
    const res = await response;
    res.resume();
    await once(res, "end");
    return res.statusCode;
  });

// The proxy protocol carries a route, not an id. Read the committed hold and
// provisional delivery while the provider still has the request open.
const provider = (
  config: TeamConfig,
  retry: boolean,
  hold?: (reply: () => void) => void
) =>
  Effect.gen(function* listen() {
    const sql = yield* SqlClient.SqlClient;
    // Admission writes a new row version. In this isolated pool the only
    // subsequent FOR UPDATE before relay is checkDispatch. Its lock leaves
    // the transaction id in xmax even after it commits.
    const pending = sql`SELECT CASE WHEN state.xmax <> '0'::xid AND state.xmax <> state.xmin
      THEN pg_xact_status(state.xmax::text::xid8) END AS decision, h->>'id' AS id, (h->>'attempt')::int AS attempt,
      h->>'account' AS account, delivery
      FROM gateway_route_state state, jsonb_array_elements(body::jsonb->'active') h
      CROSS JOIN gateway_outbox WHERE NOT ready`;
    const calls: unknown[] = [];
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/vault-ready") {
        res.end(JSON.stringify(config.slots));
        return;
      }
      if (req.url === "/accounting") {
        res.end("[]");
        return;
      }
      if (req.url === "/inventory") {
        const observedAt = Date.now() - 100;
        res.end(
          JSON.stringify(
            config.accounts.map((account) => ({
              ...route,
              account,
              observedAt,
              windows: route.windows.map((window) => ({
                ...window,
                bucket: account,
                observedAt,
                resetAt: observedAt + 60_000,
              })),
            }))
          )
        );
        return;
      }
      const call = {
        path: req.url,
        account: req.headers["x-pool-account"],
        provider: req.headers["x-pool-provider"],
        model: req.headers["x-pool-model"],
      };
      const index = calls.push(call) - 1;
      Effect.runPromise(pending)
        .then((rows) => {
          calls[index] = { ...call, rows };
          if (retry && index === 0) {
            const throttle = () => {
              res.writeHead(429, { "retry-after": "1" });
              res.end();
            };
            if (hold) {
              hold(throttle);
            } else {
              throttle();
            }
            return res;
          }
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(
            '{"status":"completed","usage":{"input_tokens":3,"output_tokens":2}}'
          );
        })
        .catch(() => res.destroy());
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
    return calls;
  });

test.each([
  { scenario: "success", count: 1 },
  { scenario: "retry", count: 2 },
  { scenario: "refusal", count: 0 },
])(
  "managed dispatch pairs every provider call with one ticket and delivery ($scenario)",
  async ({ scenario, count }) => {
    const observed = vi.spyOn(dispatch, "authorization");
    try {
      await Effect.runPromise(
        Effect.gen(function* prove() {
          const dir = yield* directory;
          const accounts = ["one", "two"];
          const config = {
            ...configFor(dir),
            accounts,
            slots: accounts.map((account) => ({
              account,
              provider: route.provider,
              service: false,
              inactive: false,
            })),
          };
          const calls = yield* provider(config, scenario === "retry");
          const active = yield* owner(config, yield* vaultFixture, 1);
          const services = observed.mock.calls[0]?.[0];
          assert.ok(services);
          const checks = vi.spyOn(services.router, "checkDispatch");
          const finishes = vi.spyOn(services.outbox, "finish");
          const relays = vi.spyOn(services.proxy, "dispatch");
          const socket = `${dir}/models`;
          const failed = yield* socketDoor(socket, accepting).open(active.door);
          const refused = scenario === "refusal";
          const status = yield* Effect.raceFirst(
            send(socket, refused ? "missing" : route.model),
            failed
          );
          assert.equal(status, refused ? 404 : 200);
          assert.equal(calls.length, count);
          const tickets = checks.mock.calls.map(([ticket]) => ticket);
          assert.equal(tickets.length, count);
          assert.deepEqual(
            relays.mock.calls.map(([target]) => target),
            tickets
          );
          assert.equal(new Set(tickets.map((t) => t.id)).size, count);
          assert.equal(new Set(tickets.map((t) => t.account)).size, count);
          const expected = tickets.map(({ id, account, attempt }, index) => {
            assert.equal(attempt, index + 1);
            assert.deepEqual(calls[index], {
              path,
              account,
              model: route.model,
              provider: route.provider,
              rows: [
                { id, account, attempt, delivery: id, decision: "committed" },
              ],
            });
            const final = attempt === count;
            return { delivery: id, status: final ? "ok" : "throttled", final };
          });
          assert.deepEqual(
            finishes.mock.calls.map((args) => [args[0], args[3]]),
            expected.flatMap(({ delivery, final }) =>
              final
                ? [[delivery, "terminal"]]
                : [
                    [delivery, "reselecting"],
                    [delivery, "retried"],
                  ]
            )
          );
          const sql = yield* SqlClient.SqlClient;
          const outbox = sql`SELECT delivery, turn->>'status' AS status,
          (turn->>'final')::boolean AS final, ready FROM gateway_outbox ORDER BY final`;
          const ledger = sql`SELECT delivery, turn->>'status' AS status,
          (turn->>'final')::boolean AS final FROM ledger_attempts ORDER BY final`;
          assert.deepEqual(
            yield* outbox,
            expected.map((row) => ({ ...row, ready: true }))
          );
          assert.deepEqual(yield* ledger, []);
          yield* active.scheduler.adjust(1000);
          assert.deepEqual(
            yield* outbox.pipe(
              Effect.repeat({ while: (rows) => rows.length > 0 })
            ),
            []
          );
          assert.deepEqual(yield* ledger, expected);
        }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
      );
    } finally {
      vi.restoreAllMocks();
    }
  }
);

test("the proxy receives no retry while the writer is waiting for renewal", async () => {
  await Effect.runPromise(
    Effect.gen(function* pausedRetry() {
      const dir = yield* directory;
      const accounts = ["one", "two"];
      const config = {
        ...configFor(dir),
        ttlMs: 30_000,
        renewMs: 5000,
        pauseMs: 10_000,
        accounts,
        slots: accounts.map((account) => ({
          account,
          provider: route.provider,
          service: false,
          inactive: false,
        })),
      };
      const ready = Promise.withResolvers<() => void>();
      const calls = yield* provider(config, true, ready.resolve);
      const observed = yield* Deferred.make<BigInt64Array>();
      const active = yield* owner(config, yield* vaultFixture, 1, (runtime) => {
        assert.ok(runtime.confirmation);
        return Deferred.succeed(observed, runtime.confirmation).pipe(
          Effect.andThen(Effect.never)
        );
      });
      const deadline = yield* Deferred.await(observed);
      const socket = `${dir}/models`;
      const failed = yield* socketDoor(socket, accepting).open(active.door);
      const reply = yield* Effect.forkChild(
        Effect.raceFirst(send(socket, route.model), failed)
      );
      const throttle = yield* Effect.promise(async () => await ready.promise);
      const sql = yield* SqlClient.SqlClient;
      yield* Effect.scoped(
        Effect.gen(function* delayRenewal() {
          yield* sql.reserve;
          yield* active.elapsed.adjust(10_000);
          throttle();
          yield* waitFor(
            "retry awaiting renewal",
            () => Atomics.load(deadline, 0) === 0n
          );
          assert.equal(calls.length, 1);
          assert.equal(reply.pollUnsafe(), undefined);
        })
      );
      assert.equal(yield* Fiber.join(reply), 200);
      assert.equal(calls.length, 2);
      assert.deepEqual(
        yield* sql`SELECT turn->>'status' AS status FROM gateway_outbox WHERE ready ORDER BY status`,
        [{ status: "ok" }, { status: "throttled" }]
      );
      yield* Fiber.interrupt(active.service);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
