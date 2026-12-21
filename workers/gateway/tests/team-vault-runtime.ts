// A real vault socket and router journal. The secrets worker and the admission
// probe are local stand-ins. No request reaches a provider or a shared engine.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";

import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  Redacted,
  References,
  Schema,
} from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { check, renew } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";

import type { TeamConfig } from "../src/team/config.ts";
import { recover } from "../src/team/managed-recovery.ts";
import { runTeam, statusHolder } from "../src/team/runtime.ts";
import type { DoorOptions } from "../src/team/transport.ts";

const account = "one";
const name = "pool.one";
export const envelope = () => randomBytes(48).toString("base64url");
export const configFor = (dir: string): TeamConfig => ({
  pool: randomUUID(),
  owner: randomUUID(),
  ttlMs: 60_000,
  renewMs: 15_000,
  drainMs: 5000,
  totalMs: 10_000,
  maxWaitMs: 1000,
  maxAgeMs: 60_000,
  pinMs: 300_000,
  maxQueue: 2,
  reserve: { tokens: 10, micros: 1, basisPoints: 1 },
  host: "127.0.0.1",
  port: 9876,
  origin: "https://example.com",
  accessPort: 9877,
  expectedBackend: "fixture",
  auditHealth: undefined,
  usageHealth: undefined,
  credentials: Redacted.make(randomBytes(32).toString("hex")),
  routing: Redacted.make(randomBytes(32).toString("hex")),
  database: Redacted.make("unused"),
  accounts: [account],
  slots: [{ account, provider: "lab", service: false, inactive: false }],
  serviceAccounts: [],
  inactiveAccounts: [],
  proxySocket: `${dir}/proxy`,
  vaultSocket: `${dir}/vault`,
  socksSocket: `${dir}/socks`,
  tools: false,
  egress: {
    route: "test",
    port: 9878,
    hosts: ["example.com"],
    exits: { test: ["192.0.2.1"] },
  },
});

export const post = (
  config: TeamConfig,
  change?: { expected: string; value: string }
) =>
  Effect.promise(async () => {
    const reply = Promise.withResolvers<number>();
    const req = request(
      {
        socketPath: config.vaultSocket,
        agent: false,
        path: "/vault",
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        headers: {
          authorization: `Bearer ${Redacted.value(config.credentials)}`,
        },
      },
      (response) => {
        response.on("error", reply.reject);
        response.on("end", () => {
          reply.resolve(response.statusCode ?? 0);
        });
        response.resume();
      }
    );
    req.on("error", reply.reject);
    if (change) {
      req.setHeader("X-Pool-Operation", "account.sign_in");
    }
    req.end(JSON.stringify({ account, expected: "", value: "", ...change }));
    return await reply.promise;
  });

export const directory = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync("/tmp/managed-vault-")),
  (path) =>
    Effect.sync(() => {
      rmSync(path, { recursive: true, force: true });
    })
);
export const vaultFixture = Effect.gen(function* vaultFixture() {
  const entered = yield* Deferred.make<undefined>();
  const resume = yield* Deferred.make<undefined>();
  let current = envelope();
  let swaps = 0;
  let pause = false;
  const backend = testLayer({
    name: "pools",
    intercept: ({ functionId, payload }) => {
      switch (functionId) {
        case "secrets::status": {
          return Effect.succeed({ key: { ok: true } });
        }
        case "secrets::get": {
          return Effect.succeed({
            name,
            ref: `secret://${name}`,
            store: "vault",
            backend: "fixture",
            consumers: ["pools"],
          });
        }
        case "secrets::resolve": {
          return Effect.succeed({ name, value: current });
        }
        case "secrets::compare-and-set": {
          return Effect.gen(function* swap() {
            swaps += 1;
            if (pause) {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(resume);
            }
            const { expected, value } = Schema.decodeUnknownSync(
              Schema.Struct({ expected: Schema.String, value: Schema.String })
            )(payload);
            const swapped = expected === current;
            if (swapped) {
              current = value;
            }
            return { swapped };
          });
        }
        default: {
          return Effect.die("unexpected worker call");
        }
      }
    },
  });
  return {
    backend,
    entered,
    resume,
    pause: () => {
      pause = true;
    },
    current: () => current,
    swaps: () => swaps,
  };
});

export const proveManagedVault = Effect.gen(function* managedVault() {
  const config = configFor(yield* directory);
  const { backend, entered, resume, pause, current, swaps } =
    yield* vaultFixture;
  yield* Effect.gen(function* requests() {
    const sql = yield* SqlClient.SqlClient;
    const recovered =
      yield* Deferred.make<Effect.Success<ReturnType<typeof recover>>>();
    // Freeze only the heartbeat so it cannot lengthen the short lease.
    const scheduler = yield* TestClock.make();
    let ready = false;
    let probes = 0;
    const runtime = yield* startRuntime({
      pool: config.pool,
      owner: config.owner,
      ttlMs: config.ttlMs,
      renewMs: config.renewMs,
      drainMs: config.drainMs,
      recover: (token) =>
        recover(config, token).pipe(
          Effect.flatMap((state) => Deferred.succeed(recovered, state)),
          Effect.asVoid
        ),
      probe: () =>
        Effect.sync(() => {
          probes += 1;
          return ready;
        }),
    }).pipe(Effect.provideService(Clock.Clock, scheduler));
    const state = yield* Deferred.await(recovered);
    yield* state.activate(runtime);
    assert.equal(yield* post(config), 403);
    assert.equal(probes, 1);
    ready = true;
    assert.equal(yield* post(config), 200);
    assert.equal(probes, 2);

    const change = { expected: current(), value: envelope() };
    const { token } = runtime;
    yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() + interval '8 seconds'
      WHERE pool=${token.pool}`;
    yield* check(token);
    assert.equal(yield* post(config, change), 403);
    assert.equal(probes, 3);
    assert.equal(swaps(), 0);
    yield* check(token);

    yield* renew(token, config.ttlMs);
    pause();
    const writing = yield* Effect.forkChild(post(config, change));
    const draining = yield* Effect.gen(function* drainInFlight() {
      yield* Deferred.await(entered).pipe(Effect.timeout(5000));
      assert.equal(probes, 4);
      const drain = yield* Effect.forkChild(runtime.drain, {
        startImmediately: true,
      });
      assert.equal(yield* runtime.ready, false);
      assert.equal(yield* post(config), 403);
      yield* check(token);
      assert.equal(drain.pollUnsafe(), undefined);
      assert.equal(runtime.isStopped(), false);
      return drain;
    }).pipe(Effect.ensuring(Deferred.succeed(resume, undefined)));
    assert.equal(yield* Fiber.join(writing), 200);
    yield* Fiber.join(draining);
    assert.equal(swaps(), 1);
    assert.ok(current() === change.value);
    assert.equal(runtime.isStopped(), true);
    assert.equal(yield* Effect.isFailure(check(token)), true);
    assert.deepEqual(
      yield* sql`SELECT outcome FROM pool_account_audit
      WHERE pool=${token.pool} ORDER BY outcome`,
      [{ outcome: "applied" }, { outcome: "denied" }]
    );
  }).pipe(Effect.provide(backend));
}).pipe(Effect.scoped);

export const proveManagedFreshness = Effect.gen(function* staleListener() {
  const config = configFor(yield* directory);
  const scheduler = yield* TestClock.make();
  const elapsed = yield* TestClock.make();
  const opened = yield* Deferred.make<DoorOptions>();
  const service = yield* Effect.forkChild(
    runTeam(
      config,
      (door) => Deferred.succeed(opened, door).pipe(Effect.as(Effect.never)),
      statusHolder(),
      yield* References.CurrentLoggers
    ).pipe(
      Effect.scoped,
      Effect.provideService(Clock.Clock, {
        ...scheduler,
        monotonicTimeNanos: elapsed.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => elapsed.monotonicTimeNanosUnsafe(),
      })
    )
  );
  const door = yield* Deferred.await(opened).pipe(Effect.timeout(5000));
  // An empty key is rejected locally. A stale runtime must refuse before
  // even that check, without waiting for its next heartbeat.
  yield* elapsed.adjust(config.ttlMs - config.renewMs);
  yield* Effect.promise(async () => {
    await assert.rejects(door.authorize("", new AbortController().signal), {
      name: "StaleOwnerError",
    });
  });
  yield* Fiber.interrupt(service);
}).pipe(Effect.scoped, Effect.provide(testLayer({ name: "pools" })));
