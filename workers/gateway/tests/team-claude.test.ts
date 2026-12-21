import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { text } from "node:stream/consumers";

import { Effect, Fiber, Logger, Redacted, References, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { test, vi } from "vitest";

import { fallbackProof } from "../src/routing/claude-fallback.ts";
import type { TeamConfig } from "../src/team/config.ts";
import * as dispatch from "../src/team/dispatch.ts";
import { socketDoor } from "../src/team/managed.ts";
import { opus, route, sonnet } from "./claude-routes.ts";
import { responseOf } from "./relay-fixtures.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const header = "x-pool-claude-fallback";
const send = (socketPath: string, model: string, marker: string) =>
  Effect.promise(async (signal) => {
    const req = request({
      socketPath,
      method: "POST",
      path: "/v1/messages",
      signal,
      headers: {
        authorization: `Bearer ${accessKey()}`,
        "content-type": "application/json",
        [header]: [marker, marker],
      },
    });
    const response = responseOf(req);
    req.end(
      JSON.stringify({
        model,
        prompt_cache_key: "session",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 16,
      })
    );
    const res = await response;
    return {
      status: res.statusCode,
      headers: res.rawHeaders,
      body: await text(res),
    };
  });

const reading = (
  model: string,
  account: string,
  exhausted: boolean,
  observedAt: number
) => {
  const r = route(model, account, exhausted ? [2] : []);
  return {
    ...r,
    aliases: model === opus ? [] : r.aliases,
    observedAt,
    windows: r.windows.map((w) => ({
      ...w,
      observedAt,
      resetAt: observedAt + 3_600_000,
    })),
  };
};

const proxy = (
  config: TeamConfig,
  beforeInventory?: (reply: () => void) => void
) =>
  Effect.gen(function* listen() {
    const sql = yield* SqlClient.SqlClient;
    const calls: {
      account: string | undefined;
      matches: boolean;
      buckets: unknown[];
    }[] = [];
    const proofs: string[] = [];
    const observedAt = Date.now() - 100;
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
        const reply = () => {
          res.end(
            JSON.stringify(
              config.accounts.flatMap((account) =>
                [opus, sonnet].map((model) =>
                  reading(model, account, account === "one", observedAt)
                )
              )
            )
          );
        };
        if (beforeInventory) {
          beforeInventory(reply);
        } else {
          reply();
        }
        return;
      }
      const account = req.headers["x-pool-account"];
      const proof = req.headers[header];
      if (Schema.is(Schema.String)(proof)) {
        proofs.push(proof);
      }
      const expected =
        account === "one"
          ? Redacted.value(
              fallbackProof(reading(sonnet, "one", true, observedAt))
            )
          : undefined;
      Effect.runPromise(sql`SELECT e->>'bucket' AS bucket FROM gateway_route_state,
       jsonb_array_elements(body::jsonb->'active') h,
       jsonb_array_elements(h->'estimates') e ORDER BY bucket`)
        .then((rows) => {
          calls.push({
            account: Schema.is(Schema.String)(account) ? account : undefined,
            matches:
              proof === expected && req.headers["x-pool-model"] === sonnet,
            buckets: rows.map((row) => row.bucket),
          });
          if (account === "two") {
            res.writeHead(429, { "retry-after": "60" });
            res.end();
            return res;
          }
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(
            '{"content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":2,"output_tokens":1}}'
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
    return { calls, proofs };
  });

const expected = (account: string) =>
  route(sonnet, account, [])
    .windows.map((w) => w.bucket)
    .filter((b) => b !== "one-seven_day_opus")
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
      const accounts = ["one", "two"];
      const config = {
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
      };
      const { calls, proofs } = yield* proxy(config);
      const active = yield* owner(config, yield* vaultFixture, 1);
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
      for (const value of [header, marker, ...proofs]) {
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
