import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ServerResponse, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { inspect } from "node:util";

import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { refreshContinuations } from "../src/proxy/refresh-continuation.ts";
import { emptyMarker } from "../src/proxy/vault-disconnect.ts";
import { serveVault } from "../src/proxy/vault.ts";
import { createRouteState, postgres } from "./team-postgres.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

const setup = Effect.gen(function* setup() {
  const config = configFor(yield* directory);
  const backend = yield* vaultFixture;
  yield* createLeaseTable;
  yield* createRouteState;
  const token = yield* acquire(config.pool, config.owner, 60_000);
  const audit = yield* accountAudit(token, {
    accounts: config.accounts,
    drainMs: 500,
    liveHolds: () => Effect.succeed(0),
  });
  let stopping = false;
  const cut: string[] = [];
  const vault = yield* serveVault({
    consumer: "pools",
    run: (task) => task,
    stopping: () => stopping,
    check: Effect.void,
    snapshot: (slot) => () => {
      cut.push(slot);
    },
    ttlMs: config.ttlMs,
    holds: () => Effect.void,
    expectedBackend: config.expectedBackend,
    accounts: config.accounts,
    key: Redacted.value(config.credentials),
    socket: config.vaultSocket,
    readiness: async () => await Promise.resolve(true),
    audit,
  }).pipe(Effect.provide(backend.backend));
  const actor = randomUUID();
  const peer = {
    supportsDisconnect: async () => await Promise.resolve(true),
    signInPending: async () => await Promise.resolve(false),
    forget: async () => await Promise.resolve(true),
  };
  const records: string[] = [];
  const disconnect = (overrides: Partial<typeof peer> = {}, account = "one") =>
    vault.disconnect(account, actor, { ...peer, ...overrides }, (who) =>
      Effect.sync(() => {
        records.push(who);
      })
    );
  return {
    actor,
    backend,
    config,
    cut,
    disconnect,
    records,
    stop: () => {
      stopping = true;
    },
  };
});

test("the managed vault writes a fresh empty version, accepts only its exact sign-in and rejects marker writes", async () => {
  await Effect.runPromise(
    Effect.gen(function* versions() {
      const { actor, backend, config, cut, disconnect, records } = yield* setup;
      const before = backend.current();
      assert.equal(yield* disconnect(), "disconnected");
      const first = backend.current();
      assert.ok(emptyMarker(first));
      assert.equal(yield* disconnect(), "disconnected");
      assert.equal(backend.swaps(), 1);
      assert.deepEqual(records, [actor]);
      assert.deepEqual(cut, ["one"]);
      assert.equal(yield* post(config), 200);
      const replacement = envelope();
      assert.equal(
        yield* post(config, { expected: first, value: replacement }, "claim"),
        403
      );
      assert.equal(yield* post(config, { expected: first, value: first }), 403);
      assert.equal(backend.swaps(), 1);
      assert.equal(
        yield* disconnect({
          signInPending: async () => await Promise.resolve(true),
        }),
        "disconnected"
      );
      const second = backend.current();
      assert.ok(emptyMarker(second) && first !== second);
      for (const expected of [first, "empty", before]) {
        assert.equal(
          yield* post(config, { expected, value: replacement }),
          403
        );
        assert.ok(backend.current() === second);
      }
      assert.equal(
        yield* post(config, { expected: second, value: replacement }),
        200
      );
      assert.ok(backend.current() === replacement);
      const sql = yield* SqlClient.SqlClient;
      const evidence = inspect(
        [
          backend.events,
          yield* sql`SELECT * FROM pool_account_audit`,
          yield* sql`SELECT * FROM events_admin_outbox`,
        ],
        { depth: null, maxArrayLength: null, maxStringLength: null }
      );
      for (const value of [first, second, before, replacement]) {
        assert.ok(!evidence.includes(value));
      }
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

const no = async () => await Promise.resolve(false);

test("a mismatched or old peer cannot trigger a clear, including replacement after the hold", async () => {
  await Effect.runPromise(
    Effect.gen(function* compatibility() {
      const { backend, config, disconnect, records, cut, stop } = yield* setup;

      yield* Effect.flip(disconnect({}, "other"));
      yield* Effect.flip(disconnect({ supportsDisconnect: no }));
      assert.deepEqual(cut, []);
      assert.equal(yield* disconnect({ forget: no }), "disconnecting");
      assert.equal(yield* post(config), 403);
      assert.equal(backend.swaps(), 0);
      assert.deepEqual(records, []);
      stop();
      yield* Effect.flip(disconnect());
      assert.equal(backend.swaps(), 0);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a lost clear reply stays excluded until another clear confirms its own marker", async () => {
  await Effect.runPromise(
    Effect.gen(function* lostClear() {
      const { backend, config, disconnect, records } = yield* setup;
      backend.loseNextReply();
      assert.equal(yield* disconnect(), "disconnecting");
      const marker = backend.current();
      assert.ok(emptyMarker(marker));
      assert.equal(yield* post(config), 403);
      assert.deepEqual(records, []);
      assert.equal(yield* disconnect(), "disconnected");
      assert.ok(emptyMarker(backend.current()) && backend.current() !== marker);
      assert.equal(records.length, 1);
      assert.equal(yield* post(config), 200);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("disconnect cuts off the original renewal while its claim waits for the provider", async () => {
  await Effect.runPromise(
    Effect.gen(function* inFlight() {
      const { backend, config, disconnect } = yield* setup;
      const value = envelope();
      assert.equal(
        yield* post(config, { expected: backend.current(), value }, "claim"),
        200
      );
      assert.equal(yield* disconnect(), "disconnected");
      assert.equal(
        yield* post(config, { expected: value, value: envelope() }, "commit"),
        403
      );
      assert.ok(emptyMarker(backend.current()));
      assert.equal(backend.swaps(), 2);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a restored old record cannot serve behind a disconnected journal, and retry clears it", async () => {
  await Effect.runPromise(
    Effect.gen(function* drift() {
      const { backend, config, disconnect } = yield* setup;
      const old = backend.current();
      assert.equal(yield* disconnect(), "disconnected");
      backend.replaceRecord(old);
      assert.equal(yield* post(config), 403);
      assert.equal(
        yield* post(config, { expected: old, value: envelope() }),
        403
      );
      assert.equal(yield* disconnect(), "disconnected");
      assert.ok(emptyMarker(backend.current()));
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("simultaneous disconnects recheck the slot after the preceding clear", async () => {
  await Effect.runPromise(
    Effect.gen(function* retries() {
      const { actor, backend, cut, disconnect, records } = yield* setup;
      const results = yield* Effect.all([disconnect(), disconnect()], {
        concurrency: 2,
      });
      assert.deepEqual(results, ["disconnected", "disconnected"]);
      assert.equal(backend.swaps(), 1);
      assert.deepEqual(cut, ["one"]);
      assert.deepEqual(records, [actor]);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a clear between the claim and registration refuses the late continuation before acknowledging it", async () => {
  const rotations = refreshContinuations();
  const hold = rotations.prepare("one");
  rotations.cancel("one");
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  await Effect.runPromise(
    Effect.flip(hold(envelope(), response, () => Effect.die("late commit")))
  );
  assert.equal(response.writableEnded, false);
});
