import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";

import { Clock, Deferred, Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { check, release } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";
import type { Turn } from "ledger/contracts";
import type { Route } from "pool-routing";
import { test } from "vitest";
import { WebSocket } from "ws";

import { makeRouter } from "../src/routing/router.ts";
import type { Services } from "../src/team/dispatch-attempt.ts";
import { authorization } from "../src/team/dispatch.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { teamDoor } from "../src/team/transport.ts";
import { listen, responseOf } from "./relay-fixtures.ts";
import { postgres } from "./team-postgres.ts";

const renewMs = 1000;
const reserve = { tokens: 1024, micros: 10_000, basisPoints: 10 };

const restore = (token: Generation, key: Redacted.Redacted) =>
  Effect.gen(function* restoreOwner() {
    const observedAt = Date.now() - 1000;
    const route: Route = {
      account: "first",
      provider: "lab",
      model: "tiny",
      aliases: [],
      billing: "quota",
      connected: true,
      healthy: true,
      maxStreams: 1,
      restriction: null,
      observedAt,
      windows: [
        {
          bucket: "first",
          unit: "tokens",
          kind: "quota",
          limit: 10_000,
          remaining: 10_000,
          shared: false,
          observedAt,
          periodMs: 3_600_000,
          resetAt: observedAt + 3_600_000,
        },
      ],
    };
    const router = makeRouter({
      pool: token.pool,
      generation: token.generation,
      check: check(token),
      key,
      inventory: Effect.succeed([route]),
      maxAgeMs: 60_000,
      maxQueue: 1,
      maxWaitMs: 5000,
      pinMs: 60_000,
    });
    yield* router.initialize;
    yield* router.recover;
    return { router, outbox: yield* openOutbox(token) };
  });

const start = (pool: string, key: Redacted.Redacted) =>
  Effect.gen(function* startOwner() {
    const ready =
      yield* Deferred.make<Effect.Success<ReturnType<typeof restore>>>();
    // Only the heartbeat sleeps on virtual time. Ledger checks the database clock.
    const clock = yield* TestClock.make();
    const runtime = yield* startRuntime({
      pool,
      owner: randomUUID(),
      ttlMs: 60_000,
      renewMs,
      drainMs: 5000,
      probe: () => Effect.succeed(true),
      recover: (token) =>
        restore(token, key).pipe(
          Effect.flatMap((state) => Deferred.succeed(ready, state)),
          Effect.asVoid
        ),
    }).pipe(Effect.provideService(Clock.Clock, clock));
    return { runtime, clock, ...(yield* Deferred.await(ready)) };
  });

const delta = (text: string) =>
  JSON.stringify({ type: "response.output_text.delta", delta: text });
const prefix = [delta("one"), delta("two")];
const sse = (event: string) => `data: ${event}\n\n`;

const upstream = (clock: Clock.Clock) => {
  const attempts: string[] = [];
  const buffered = Promise.withResolvers<() => void>();
  const cancelled = Promise.withResolvers<number>();
  const proxy: Services["proxy"] = {
    dispatch: async (ticket, _path, _body, signal) => {
      attempts.push(ticket.id);
      assert.ok(signal);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const emit = (event: string) => {
            controller.enqueue(Buffer.from(sse(event)));
          };
          for (const event of prefix) {
            emit(event);
          }
          // Race more provider bytes against interruption, before the door closes.
          const late = () => {
            emit(delta("late"));
            emit(JSON.stringify({ type: "response.completed" }));
          };
          signal.addEventListener("abort", late, { once: true });
          buffered.resolve(() => {
            signal.removeEventListener("abort", late);
            emit(delta("buffered"));
            emit(JSON.stringify({ type: "response.completed" }));
            controller.close();
          });
        },
        cancel() {
          cancelled.resolve(clock.currentTimeMillisUnsafe());
        },
      });
      return await Promise.resolve(
        new Response(body, {
          headers: { "content-type": "text/event-stream" },
        })
      );
    },
  };
  return {
    proxy,
    attempts,
    cancelled: cancelled.promise,
    buffered: buffered.promise,
  };
};

const stream = async (port: number, websocket: boolean, body: string) => {
  const url = `127.0.0.1:${port}/v1/responses`;
  const headers = { authorization: `Bearer ${randomUUID()}` };
  const expected = websocket ? prefix.join("") : prefix.map(sse).join("");
  const started = Promise.withResolvers<undefined>();
  const closed = Promise.withResolvers<string>();
  let received = "";
  const read = (chunk: Buffer) => {
    received += chunk.toString();
    if (received.length >= expected.length) {
      started.resolve(undefined);
    }
  };
  if (websocket) {
    const socket = new WebSocket(`ws://${url}`, { headers });
    socket.on("message", read);
    socket.once("close", () => {
      closed.resolve("closed");
    });
    socket.once("error", closed.reject);
    await once(socket, "open");
    socket.send(body);
  } else {
    const req = request(`http://${url}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
    });
    const response = responseOf(req);
    req.end(body);
    const res = await response;
    assert.equal(res.statusCode, 200);
    res.on("data", read);
    res.once("end", () => {
      closed.resolve("ended");
    });
    res.once("aborted", () => {
      closed.resolve("aborted");
    });
    res.once("error", closed.reject);
  }
  await Promise.race([started.promise, closed.promise]);
  assert.equal(received, expected);
  return async () => {
    assert.equal(await closed.promise, websocket ? "closed" : "aborted");
    assert.equal(received, expected);
  };
};

const unused = async () => {
  await Promise.reject(new Error("unexpected route"));
};

const exercise = (websocket: boolean, paused = false) =>
  Effect.gen(function* loseLease() {
    const sql = yield* SqlClient.SqlClient;
    const pool = randomUUID();
    const key = Redacted.make(randomUUID());
    const { runtime, router, outbox, clock } = yield* start(pool, key);
    const { proxy, attempts, cancelled, buffered } = upstream(clock);
    // This clock advances while the owner and its heartbeat are paused.
    const elapsed = yield* TestClock.make();
    const windowMs = 59_000;
    const principal = {
      caller: randomUUID(),
      credential: randomUUID(),
      team: "scope",
      maxConcurrent: 1,
      entitlements: [],
      admin: false,
      expiresAt: Date.now() + 60_000,
    };
    const run = Effect.runPromiseWith(
      yield* Effect.context<SqlClient.SqlClient>()
    );
    const faults: string[] = [];
    const writes: string[] = [];
    const authorize = authorization({
      access: { verify: async () => await Promise.resolve(principal) },
      check: check(runtime.token),
      stopped: runtime.isStopped,
      fresh: () => elapsed.currentTimeMillisUnsafe() < windowMs,
      fault: (phase) =>
        Effect.sync(() => {
          faults.push(phase);
        }).pipe(Effect.andThen(runtime.fault)),
      run: async (task, signal) =>
        await run(privateSql(runtime.run(task)), { signal }),
      readCatalog: async () => await Promise.resolve([]),
      restored: Effect.succeed(true),
      proxy,
      router,
      outbox,
      reserve,
    });
    const door = teamDoor({
      authorize: async (credential, signal) => {
        const auth = await authorize(credential, signal);
        return {
          ...auth,
          dispatch: async (input, output) => {
            const { write } = output;
            if (!write) {
              return await auth.dispatch(input, output);
            }
            // An aborted HTTP connection can hide a write from the client.
            return await auth.dispatch(input, {
              signal: output.signal,
              write: async (chunk, streamed) => {
                writes.push(Buffer.from(chunk).toString());
                await write(chunk, streamed);
              },
            });
          },
        };
      },
      access: unused,
      console: unused,
      health: async () => await Promise.resolve(true),
      totalMs: 60_000,
    });
    yield* Effect.addFinalizer(() => Effect.sync(door.close));
    const port = yield* Effect.promise(async () => await listen(door.server));
    const body = JSON.stringify({
      type: websocket ? "response.create" : undefined,
      model: "tiny",
      stream: true,
    });
    const verifyClose = yield* Effect.promise(
      async () => await stream(port, websocket, body)
    );
    const estimate = Buffer.byteLength(body) + reserve.tokens;
    const held = yield* router.snapshot;
    assert.deepEqual(
      held.charges.map((c) => [c.amount, c.settledAt]),
      [[estimate, null]]
    );
    const state = sql`SELECT body FROM gateway_route_state WHERE pool=${pool}`;
    const before = yield* state;
    const pending = sql<{
      delivery: string;
      turn: Turn;
      ready: boolean;
    }>`SELECT delivery,turn,ready FROM gateway_outbox`;
    const rows = yield* pending;
    const [row] = rows;
    assert.ok(row);
    assert.equal(rows.length, 1);
    assert.equal(row.ready, false);
    assert.partialDeepStrictEqual(row.turn, {
      status: "interrupted",
      input: null,
      output: null,
      cacheRead: null,
      cacheWrite: null,
      actualUsd: null,
    });

    if (paused) {
      yield* elapsed.adjust(windowMs);
      assert.equal(runtime.isStopped(), false);
      const resume = yield* Effect.promise(async () => await buffered);
      resume();
      yield* Effect.promise(verifyClose);
      assert.deepEqual(writes, websocket ? [] : prefix.map(sse));
      assert.equal(yield* outbox.flush, 1);
      assert.equal(yield* outbox.flush, 0);
      assert.deepEqual(yield* sql`SELECT delivery,turn FROM ledger_attempts`, [
        { delivery: row.delivery, turn: row.turn },
      ]);
      assert.deepEqual(attempts, [row.delivery]);
      assert.deepEqual(faults, []);
      return;
    }
    // Expire the SQL lease without notifying the runtime. Its next renewal must fail.
    yield* release(runtime.token);
    yield* clock.adjust(renewMs - 1);
    assert.equal(runtime.isStopped(), false);
    yield* clock.adjust(1);
    yield* runtime.stopped;
    assert.equal(yield* Effect.promise(async () => await cancelled), renewMs);
    yield* Effect.promise(verifyClose);
    assert.deepEqual(faults, ["settlement_failed"]);
    assert.deepEqual(yield* state, before);
    assert.deepEqual(yield* pending, rows);

    const next = yield* start(pool, key);
    assert.equal(next.runtime.token.generation, runtime.token.generation + 1);
    assert.deepEqual(yield* pending, [{ ...row, ready: true }]);
    assert.equal(yield* next.outbox.flush, 1);
    assert.equal(yield* next.outbox.flush, 0);
    assert.deepEqual(yield* pending, []);
    assert.deepEqual(yield* sql`SELECT delivery,turn FROM ledger_attempts`, [
      { delivery: row.delivery, turn: row.turn },
    ]);
    const recovered = yield* next.router.snapshot;
    assert.deepEqual(recovered.streams, []);
    assert.deepEqual(
      recovered.charges.map((c) => [c.unit, c.amount, c.settledAt !== null]),
      [["tokens", estimate, true]]
    );
    yield* next.router.recover;
    assert.deepEqual(yield* next.router.snapshot, recovered);
    assert.deepEqual(attempts, [row.delivery]);
  });

test.each(["HTTP", "WebSocket"])(
  "%s lease loss cuts off a live stream and recovers one interrupted attempt without replay",
  async (transport) => {
    await Effect.runPromise(
      exercise(transport === "WebSocket").pipe(
        Effect.scoped,
        Effect.provide(postgres)
      )
    );
  }
);

test.each(["HTTP", "WebSocket"])(
  "%s resumed after the freshness window drops buffered output before the heartbeat",
  async (transport) => {
    await Effect.runPromise(
      exercise(transport === "WebSocket", true).pipe(
        Effect.scoped,
        Effect.provide(postgres)
      )
    );
  }
);
