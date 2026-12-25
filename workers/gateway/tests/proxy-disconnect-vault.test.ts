import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ServerResponse, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { inspect } from "node:util";

import { Effect, Fiber, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  createLeaseTable,
  release,
  renew,
  withConfirmation,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { refreshContinuations } from "../src/proxy/refresh-continuation.ts";
import { emptyMarker } from "../src/proxy/vault-records.ts";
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
  let fresh = true;
  let suspendOnCheck = false;
  const guard = withConfirmation(token, {
    fresh: () => fresh,
    wait: Effect.sync(() => fresh),
    fault: Effect.void,
  });
  const audit = yield* accountAudit(guard, {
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
    fresh: () => fresh,
    check: Effect.void,
    snapshot: (slot) => () => {
      cut.push(slot);
    },
    ttlMs: config.ttlMs,
    holds: () =>
      Effect.sync(() => {
        if (suspendOnCheck) {
          fresh = false;
          suspendOnCheck = false;
        }
      }),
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
  const disconnect = (
    overrides: Partial<typeof peer> = {},
    account = "one",
    deadline?: number
  ) =>
    vault.disconnect(
      account,
      actor,
      { ...peer, ...overrides },
      (who) =>
        Effect.sync(() => {
          records.push(who);
        }),
      deadline
    );
  return {
    actor,
    // The next owner of the pool reads the same journal after a restart.
    restarted: Effect.gen(function* restart() {
      yield* release(token);
      const next = yield* acquire(config.pool, randomUUID(), 60_000);
      return yield* accountAudit(next, {
        accounts: config.accounts,
        drainMs: 500,
        liveHolds: () => Effect.succeed(0),
      });
    }),
    backend,
    config,
    cut,
    disconnect,
    records,
    suspend: () => {
      fresh = false;
    },
    suspendAtSwap: () => {
      suspendOnCheck = true;
    },
    confirm: renew(token, 60_000).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          fresh = true;
        })
      )
    ),
    stop: () => {
      stopping = true;
    },
  };
});

test("a suspended disconnect skips the handshake and a late suspension leaves the clear held until an explicit retry", async () => {
  await Effect.runPromise(
    Effect.gen(function* paused() {
      const slot = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const rows = sql`SELECT phase FROM pool_account_audit`;
      const original = slot.backend.current();
      let probes = 0;
      const request = slot.disconnect({
        supportsDisconnect: async () => {
          probes += 1;
          return await Promise.resolve(true);
        },
      });
      slot.suspend();
      yield* Effect.flip(request);
      assert.equal(probes, 0);
      assert.deepEqual(slot.cut, []);
      assert.deepEqual(yield* rows, []);
      yield* slot.confirm;
      slot.suspendAtSwap();
      assert.equal(yield* request, "disconnecting");
      assert.equal(probes, 1);
      assert.deepEqual(yield* rows, [{ phase: "disconnecting" }]);
      assert.deepEqual(slot.records, []);
      assert.equal(slot.backend.swaps(), 0);
      assert.ok(slot.backend.current() === original);
      yield* Effect.flip(request);
      assert.equal(probes, 1);
      yield* slot.confirm;
      assert.equal(slot.backend.swaps(), 0);
      assert.equal(yield* request, "disconnected");
      assert.equal(slot.backend.swaps(), 1);
      assert.ok(emptyMarker(slot.backend.current()));
      assert.deepEqual(slot.records, [slot.actor]);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a positive lease read arriving during suspension cannot clear a refresh claim", async () => {
  await Effect.runPromise(
    Effect.gen(function* lateCommit() {
      const slot = yield* setup;
      const claim = { expected: slot.backend.current(), value: envelope() };
      assert.equal(yield* post(slot.config, claim, "claim"), 200);
      slot.suspendAtSwap();
      const commit = { expected: claim.value, value: envelope() };
      assert.equal(yield* post(slot.config, commit, "commit"), 403);
      assert.equal(slot.backend.swaps(), 1);
      assert.ok(slot.backend.current() === claim.value);
      yield* slot.confirm;
      assert.equal(yield* post(slot.config, commit, "commit"), 403);
      assert.equal(slot.backend.swaps(), 1);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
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

// The account's old sign-in, or the new one, waits in the writer for a store
// at its limit. A sign-out in that time ends the account for good.
test("a sign-out while a commit waits for the store is never undone by that commit", async () => {
  await Effect.runPromise(
    Effect.gen(function* waiting() {
      const { backend, config, disconnect } = yield* setup;
      const claim = envelope();
      assert.equal(
        yield* post(
          config,
          { expected: backend.current(), value: claim },
          "claim"
        ),
        200
      );
      backend.limit(true);
      const commit = yield* Effect.forkScoped(
        post(config, { expected: claim, value: envelope() }, "commit")
      );
      while (
        backend.calls.filter((id) => id === "secrets::compare-and-set").length <
        2
      ) {
        yield* Effect.sleep(5);
      }
      // It is still waiting, with nothing decided.
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`SELECT phase,outcome FROM pool_account_audit`,
        [{ phase: "pending", outcome: null }]
      );
      assert.equal(yield* disconnect(), "disconnecting");
      backend.limit(false);
      assert.equal(yield* Fiber.join(commit), 403);
      assert.equal(yield* disconnect(), "disconnected");
      const marker = backend.current();
      assert.ok(emptyMarker(marker));
      assert.equal(
        yield* post(config, { expected: marker, value: envelope() }),
        200
      );
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

// What the commit carries exists nowhere else, so neither a pause of the lease
// nor a planned stop gives it up while the store would take it.
test.each(["pause", "stop"])(
  "a commit that waits for the store survives a %s",
  async (event) => {
    await Effect.runPromise(
      Effect.gen(function* interrupted() {
        const { backend, config, confirm, stop, suspend } = yield* setup;
        const claim = envelope();
        const value = envelope();
        assert.equal(
          yield* post(
            config,
            { expected: backend.current(), value: claim },
            "claim"
          ),
          200
        );
        // Refused, the next try comes in a second. Unanswered, in five minutes.
        if (event === "stop") {
          backend.silence(true);
        } else {
          backend.limit(true);
        }
        const commit = yield* Effect.forkScoped(
          post(config, { expected: claim, value }, "commit")
        );
        const swaps = () =>
          backend.calls.filter((id) => id === "secrets::compare-and-set")
            .length;
        while (swaps() < 2) {
          yield* Effect.sleep(5);
        }
        yield* Effect.sleep(50);
        backend.limit(false);
        backend.silence(false);
        if (event === "stop") {
          stop();
        } else {
          suspend();
          yield* Effect.sleep(1500);
          assert.equal(swaps(), 2);
          assert.equal(backend.current(), claim);
          yield* confirm;
        }
        assert.equal(yield* Fiber.join(commit), 200);
        assert.equal(backend.current(), value);
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);

// An account whose renewal nobody can judge gets a new sign-in while the pool
// runs on: signed out, then signed in, by the same writer or the next one.
test.each(["this writer", "the next writer"])(
  "a claim nobody can judge ends with a sign-out and a new sign-in at %s",
  async (which) => {
    await Effect.runPromise(
      Effect.gen(function* repaired() {
        const { backend, config, disconnect, restarted } = yield* setup;
        const sql = yield* SqlClient.SqlClient;
        assert.equal(
          yield* post(
            config,
            { expected: backend.current(), value: envelope() },
            "claim"
          ),
          200
        );
        if (which === "the next writer") {
          const audit = yield* restarted;
          assert.equal(yield* audit.isAvailable("one"), false);
          assert.equal(
            yield* audit.disconnect({
              account: "one",
              actor: randomUUID(),
              stopping: () => false,
              pending: Effect.succeed(true),
              cut: () => {},
              forget: Effect.void,
              clear: Effect.void,
              record: () => Effect.void,
            }),
            "disconnected"
          );
          yield* audit.perform(
            "one",
            "account.sign_in",
            Effect.succeed("applied"),
            undefined,
            undefined,
            true
          );
          assert.equal(yield* audit.isAvailable("one"), true);
        } else {
          assert.equal(yield* post(config), 403);
          assert.equal(yield* disconnect(), "disconnected");
          const fresh = envelope();
          assert.equal(
            yield* post(config, { expected: backend.current(), value: fresh }),
            200
          );
          assert.equal(backend.current(), fresh);
          assert.equal(yield* post(config), 200);
        }
        assert.deepEqual(
          yield* sql`SELECT id FROM pool_account_audit WHERE phase IN ('disconnecting','disconnected')
            OR outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL)`,
          []
        );
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);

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

test.each(["disconnect", "suspension"])(
  "a %s before registration prevents the claim acknowledgement",
  async (cause) => {
    let current = true;
    const rotations = refreshContinuations(() => current);
    const hold = rotations.prepare("one");
    if (cause === "disconnect") {
      rotations.cancel("one");
    } else {
      current = false;
    }
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    await Effect.runPromise(
      Effect.flip(hold(envelope(), response, () => Effect.die("late commit")))
    );
    assert.equal(response.writableEnded, false);
  }
);

// The store can't confirm the clear, or even say what the slot holds. The
// account still closes at once and stays closed for the next writer.
test.each(["rate_limited", "auth_failed", "unreachable", "hanging"] as const)(
  "a sign-out while the store says %s closes the account first and is finished later",
  async (trouble) => {
    await Effect.runPromise(
      Effect.gen(function* closed() {
        const { backend, config, cut, disconnect, records, restarted } =
          yield* setup;
        const sql = yield* SqlClient.SqlClient;
        const rows = sql`SELECT phase FROM pool_account_audit WHERE pool=${config.pool}`;
        assert.equal(yield* post(config), 200);
        const original = backend.current();
        const interrupt = (now: boolean) => {
          if (trouble === "hanging") {
            backend.stallRead(now);
          } else {
            backend.limit(now, trouble);
          }
        };
        interrupt(true);
        const deadline = performance.now() + 2500;
        assert.equal(yield* disconnect({}, "one", deadline), "disconnecting");
        assert.deepEqual(cut, ["one"]);
        assert.deepEqual(yield* rows, [{ phase: "disconnecting" }]);
        assert.deepEqual(records, []);
        assert.ok(backend.current() === original);
        assert.equal(yield* post(config), 403);
        interrupt(false);
        // The old record is readable again, and still opens nothing.
        assert.equal(yield* post(config), 403);
        assert.equal(yield* disconnect(), "disconnected");
        assert.ok(emptyMarker(backend.current()));
        assert.equal(records.length, 1);
        const next = yield* restarted;
        assert.equal(yield* next.available("one"), "disconnected");
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);

test("an unfinished sign-out stays closed across a restart", async () => {
  await Effect.runPromise(
    Effect.gen(function* survives() {
      const { backend, disconnect, restarted } = yield* setup;
      backend.limit(true);
      assert.equal(yield* disconnect(), "disconnecting");
      const next = yield* restarted;
      assert.equal(yield* next.isAvailable("one"), false);
      yield* Effect.flip(next.available("one"));
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("repeating a sign-out while the store is limited leaves the slot ready for its next sign-in", async () => {
  await Effect.runPromise(
    Effect.gen(function* repeated() {
      const { backend, config, disconnect } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      assert.equal(yield* disconnect(), "disconnected");
      backend.limit(true);
      assert.equal(yield* disconnect(), "disconnected");
      assert.deepEqual(
        yield* sql`SELECT phase FROM pool_account_audit WHERE pool=${config.pool}`,
        [{ phase: "disconnected" }]
      );
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
