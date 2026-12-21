// Real HTTP, proxy and vault sockets, dispatch, router and lease. Access,
// dependency probes, the proxy server and the secrets backend are stand-ins.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";

import { Clock, Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { acquire, check, fenced } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";

import { liveHolds } from "../src/routing/drain.ts";
import type { TeamConfig } from "../src/team/config.ts";
import { authorization } from "../src/team/dispatch.ts";
import { recover } from "../src/team/managed-recovery.ts";
import { notFound } from "../src/team/runtime.ts";
import { teamDoor } from "../src/team/transport.ts";
import { listen, responseOf } from "./relay-fixtures.ts";
import { route } from "./team-dispatch-fixture.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-runtime.ts";

const prefix =
  'data: {"type":"response.output_text.delta","delta":"first"}\n\n';
const proxySocket = (config: TeamConfig) =>
  Effect.gen(function* serve() {
    const aborted = Promise.withResolvers<undefined>();
    const attempts: unknown[] = [];
    let resume: (() => void) | undefined;
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/inventory") {
        const observedAt = Date.now() - 100;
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
        return;
      }
      attempts.push(req.headers["x-pool-account"]);
      res.on("close", () => {
        if (!res.writableEnded) {
          aborted.resolve(undefined);
        }
      });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(prefix);
      resume = () => {
        assert.equal(res.destroyed, false);
        res.write(prefix);
        res.end('data: {"type":"response.completed"}\n\n');
      };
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
    return {
      attempts,
      aborted: aborted.promise,
      resume: () => {
        assert.ok(resume);
        resume();
      },
    };
  });

const start = (config: TeamConfig) =>
  Effect.gen(function* owner() {
    const ready =
      yield* Deferred.make<Effect.Success<ReturnType<typeof recover>>>();
    const runtime = yield* startRuntime({
      ...config,
      probe: () => Effect.succeed(true),
      recover: (token) =>
        recover(config, token).pipe(
          Effect.flatMap((state) => Deferred.succeed(ready, state)),
          Effect.asVoid
        ),
    });
    return { runtime, state: yield* Deferred.await(ready) };
  });

const stream = ({ runtime, state }: Effect.Success<ReturnType<typeof start>>) =>
  Effect.gen(function* send() {
    const run = Effect.runPromiseWith(
      yield* Effect.context<SqlClient.SqlClient>()
    );
    const principal = {
      caller: randomUUID(),
      credential: randomUUID(),
      team: "scope",
      maxConcurrent: 1,
      entitlements: [],
      admin: false,
      expiresAt: Date.now() + 60_000,
    };
    const authorize = authorization({
      access: { verify: async () => await Promise.resolve(principal) },
      check: check(runtime.token),
      stopped: runtime.isStopped,
      fresh: runtime.fresh,
      fault: () => runtime.fault,
      run: async (task, signal) =>
        await run(privateSql(runtime.run(task)), { signal }),
      restored: Effect.succeed(true),
      proxy: state.proxy,
      router: state.router,
      outbox: state.outbox,
      reserve: { tokens: 10, micros: 10, basisPoints: 1 },
    });
    const door = teamDoor({
      authorize,
      access: notFound,
      console: notFound,
      health: async () => await Promise.resolve(true),
      totalMs: 60_000,
    });
    yield* Effect.addFinalizer(() => Effect.sync(door.close));
    const port = yield* Effect.promise(async () => await listen(door.server));
    const req = request(`http://127.0.0.1:${port}/v1/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${randomUUID()}`,
        "content-type": "application/json",
      },
    });
    const response = responseOf(req);
    req.end(JSON.stringify({ model: route.model, stream: true }));
    const res = yield* Effect.promise(async () => await response);
    assert.equal(res.statusCode, 200);
    const first = Promise.withResolvers<undefined>();
    const closed = Promise.withResolvers<undefined>();
    let text = "";
    res.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      if (text.length >= prefix.length) {
        first.resolve(undefined);
      }
    });
    res.on("close", () => {
      closed.resolve(undefined);
    });
    yield* Effect.promise(async () => {
      await first.promise;
    });
    assert.equal(text, prefix);
    return Effect.gen(function* interrupted() {
      yield* Effect.promise(async () => {
        await closed.promise;
      });
      assert.equal(res.complete, false);
      assert.equal(text, prefix);
    });
  });

export const takeover = (frozen: boolean) =>
  Effect.gen(function* prove() {
    const sql = yield* SqlClient.SqlClient;
    const config = configFor(yield* directory);
    const next = {
      ...config,
      owner: randomUUID(),
      socksSocket: `${yield* directory}/next`,
    };
    const proxy = yield* proxySocket(config);
    const vault = yield* vaultFixture;
    const elapsed = yield* TestClock.make();
    const scheduler = yield* TestClock.make({ warningDelay: "15 seconds" });
    const ttlMs = 4500;
    const renewMs = 1500;
    const first = yield* start({ ...config, ttlMs, renewMs }).pipe(
      Effect.provide(vault.backend),
      Effect.provideService(Clock.Clock, {
        ...scheduler,
        monotonicTimeNanos: elapsed.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => elapsed.monotonicTimeNanosUnsafe(),
      })
    );
    const { token } = first.runtime;
    const interrupted = yield* stream(first);
    const holds = fenced(token, liveHolds(token, "one"));
    assert.equal(yield* holds, 1);
    assert.deepEqual(proxy.attempts, ["one"]);
    const [pending] = yield* sql<{
      delivery: string;
    }>`SELECT delivery FROM gateway_outbox WHERE NOT ready`;
    assert.ok(pending);
    const [lease] = yield* sql<{
      deadline: string;
    }>`SELECT expires_at::text AS deadline FROM pool_leases WHERE pool=${config.pool}`;
    assert.ok(lease);
    // Start the contender independently. The database clock alone determines
    // when it can acquire, regardless of either socket or the first owner.
    const refused = yield* Deferred.make<undefined>();
    const successor = yield* Effect.forkChild(
      Effect.gen(function* replace() {
        const early = yield* Effect.flip(
          acquire(next.pool, next.owner, next.ttlMs)
        );
        assert.equal(early._tag, "LeaseLost");
        yield* Deferred.succeed(refused, undefined);
        const [remaining] = yield* sql<{
          ms: number;
        }>`SELECT ceil(extract(epoch FROM (${lease.deadline}::timestamptz-clock_timestamp()))*1000)::integer AS ms`;
        assert.ok(remaining && remaining.ms > 0);
        yield* Effect.sleep(remaining.ms + 10);
        const [expired] =
          yield* sql`SELECT 1 WHERE clock_timestamp() >= ${lease.deadline}::timestamptz`;
        assert.ok(expired);
        const { runtime, state } = yield* start(next);
        assert.equal(runtime.token.generation, token.generation + 1);
        assert.equal(
          yield* fenced(runtime.token, liveHolds(runtime.token, "one")),
          0
        );
        yield* state.activate(runtime);
        const change = { expected: vault.current(), value: envelope() };
        assert.equal(yield* post(next, change), 200);
        assert.equal(vault.current(), change.value);
        assert.equal(vault.swaps(), 1);
      }).pipe(Effect.provide(vault.backend))
    );
    yield* Deferred.await(refused);
    yield* elapsed.adjust(ttlMs - renewMs);
    assert.equal(first.runtime.isStopped(), false);
    assert.equal(first.runtime.fresh(), false);
    if (frozen) {
      // SIGSTOP can leave the upstream open across a swap. The example proxy
      // bounds response headers at two minutes, with no whole-stream deadline.
      // Gateway's 150 s idle and total timers cannot run while it is frozen.
      yield* Fiber.join(successor);
      proxy.resume();
      yield* interrupted;
    } else {
      // Refuse the delayed heartbeat and settlement without expiring the lease
      // by hand. The successor must still recover the unsettled hold.
      yield* sql`CREATE FUNCTION refuse_old_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'write refused'; END $$`;
      yield* sql`CREATE TRIGGER no_renew BEFORE UPDATE ON pool_leases
      FOR EACH ROW WHEN (NEW.generation=OLD.generation) EXECUTE FUNCTION refuse_old_write()`;
      yield* sql`CREATE TRIGGER no_finish BEFORE UPDATE ON gateway_route_state
      FOR EACH ROW WHEN ((NEW.body::jsonb->>'generation')='1') EXECUTE FUNCTION refuse_old_write()`;
      yield* scheduler.adjust(renewMs);
      yield* first.runtime.stopped;
      yield* Effect.promise(async () => {
        await proxy.aborted;
      }).pipe(Effect.timeout(2000));
      yield* interrupted;
      yield* check(token);
      assert.equal(yield* holds, 1);
      const [before] =
        yield* sql`SELECT 1 FROM pool_leases WHERE pool=${token.pool}
      AND expires_at=${lease.deadline}::timestamptz AND clock_timestamp() < expires_at`;
      assert.ok(before);
      yield* sql`DROP TRIGGER no_finish ON gateway_route_state`;
      yield* sql`DROP TRIGGER no_renew ON pool_leases`;
      yield* sql`DROP FUNCTION refuse_old_write()`;
      yield* Fiber.join(successor);
    }
    assert.deepEqual(proxy.attempts, ["one"]);
    assert.deepEqual(
      yield* sql`SELECT ready, turn->>'status' AS status FROM gateway_outbox
      WHERE delivery=${pending.delivery}`,
      [{ ready: true, status: "interrupted" }]
    );
  }).pipe(Effect.scoped, Effect.timeout(12_000));
