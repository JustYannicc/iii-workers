// What one check for everybody may and may not hide. The door, the router, the
// vault socket, the journal and the lease are real. The sidecar is a stand-in
// that reads its own account's record before each provider call, as it does.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

import { Clock, Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import type { TeamConfig } from "../src/team/config.ts";
import { recover } from "../src/team/managed-recovery.ts";
import { teamDoor } from "../src/team/transport.ts";
import { listen } from "./relay-fixtures.ts";
import { route } from "./team-dispatch-fixture.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

interface Sidecar {
  ready: boolean;
  /** What a provider call answers instead of a reply. */
  refusal?:
    | {
        readonly status: number;
        readonly headers?: Readonly<Record<string, string>>;
      }
    | undefined;
  /** Told of a provider call that gets no answer. */
  silent?: ((call: ServerResponse) => void) | undefined;
}

const sidecar = (config: TeamConfig) =>
  Effect.gen(function* serveSidecar() {
    const seen = { checks: 0, inventories: 0, provider: 0 };
    const state: Sidecar = { ready: true };
    const answer = async (path: string | undefined) => {
      if (path === "/slots") {
        return config.slots;
      }
      if (path === "/vault-ready") {
        seen.checks += 1;
        return state.ready ? config.slots : [];
      }
      if (path === "/accounting") {
        return [];
      }
      if (path === "/inventory") {
        seen.inventories += 1;
        const observedAt = Date.now() - 100;
        return [
          {
            ...route,
            observedAt,
            windows: route.windows.map((w) => ({
              ...w,
              observedAt,
              resetAt: observedAt + 60_000,
            })),
          },
        ];
      }
      if (path === "/sign-in/pending") {
        return { pending: false };
      }
      if (state.refusal) {
        return;
      }
      if ((await Effect.runPromise(post(config))) !== 200) {
        return;
      }
      seen.provider += 1;
      return { usage: { input_tokens: 1, output_tokens: 1 } };
    };
    const reply = async (path: string | undefined, res: ServerResponse) => {
      const body = await answer(path);
      const { status = 503, headers } =
        (body ? undefined : state.refusal) ?? {};
      res
        .writeHead(body ? 200 : status, {
          "content-type": "application/json",
          "x-pool-empty": "pool-v1",
          ...headers,
        })
        .end(JSON.stringify(body ?? {}));
    };
    const server = createServer((req, res) => {
      req.resume();
      if (state.silent && req.url === "/v1/responses") {
        state.silent(res);
        return;
      }
      void reply(req.url, res);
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
    return { seen, state };
  });

const poolWith = (extra: Partial<TeamConfig> = {}) =>
  Effect.gen(function* startPool() {
    const config = { ...configFor(yield* directory), ...extra };
    const proxy = yield* sidecar(config);
    const vault = yield* vaultFixture;
    const revocation = { revoked: false };
    const running = yield* owner(config, vault, 1, undefined, revocation);
    const door = teamDoor(running.door);
    yield* Effect.addFinalizer(() => Effect.sync(door.close));
    const port = yield* Effect.promise(async () => await listen(door.server));
    const key = accessKey();
    const send = async (signal?: AbortSignal) => {
      const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
        method: "POST",
        ...(signal && { signal }),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: route.model }),
      });
      await response.arrayBuffer();
      return response.status;
    };
    const ask = Effect.promise(async () => await send());
    // Starts a new half second: the kept answers are too old from here on.
    yield* running.elapsed.adjust(500);
    assert.equal(yield* ask, 200);
    assert.equal(proxy.seen.provider, 1);
    return {
      ...proxy,
      ...running,
      running,
      config,
      vault,
      revocation,
      ask,
      send,
    };
  });
const pool = poolWith();

const prove = async <A, E>(
  body: Effect.Effect<A, E, Effect.Services<typeof pool>>
) => {
  await Effect.runPromise(
    body.pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(20_000))
  );
};

test("requests of the same half second share one check and one inventory", async () => {
  await prove(
    Effect.gen(function* share() {
      const { seen, elapsed, ask } = yield* pool;
      const { checks, inventories } = seen;
      for (let i = 0; i < 5; i += 1) {
        assert.equal(yield* ask, 200);
      }
      yield* elapsed.adjust(499);
      assert.equal(yield* ask, 200);
      assert.deepEqual(
        [seen.checks, seen.inventories, seen.provider],
        [checks, inventories, 7]
      );
      yield* elapsed.adjust(1);
      assert.equal(yield* ask, 200);
      assert.deepEqual(
        [seen.checks, seen.inventories, seen.provider],
        [checks + 1, inventories + 1, 8]
      );
    })
  );
});

test("a pool whose accounts fail their check closes after half a second, and no failure is kept", async () => {
  await prove(
    Effect.gen(function* failing() {
      const { seen, state, elapsed, ask } = yield* pool;
      state.ready = false;
      yield* elapsed.adjust(499);
      assert.equal(yield* ask, 200);
      yield* elapsed.adjust(1);
      assert.equal(yield* ask, 503);
      assert.equal(yield* ask, 503);
      assert.equal(seen.provider, 2);
      state.ready = true;
      assert.equal(yield* ask, 200);
    })
  );
});

test("a revoked key and a person who left are refused at once", async () => {
  await prove(
    Effect.gen(function* revoke() {
      const { seen, revocation, ask } = yield* pool;
      revocation.revoked = true;
      assert.equal(yield* ask, 401);
      assert.equal(seen.provider, 1);
    })
  );
});

test("a lost lease serves nobody at once", async () => {
  await prove(
    Effect.gen(function* loseLease() {
      const { seen, config, ask } = yield* pool;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE pool_leases SET owner='another',generation=generation+1 WHERE pool=${config.pool}`;
      assert.notEqual(yield* ask, 200);
      assert.equal(seen.provider, 1);
    })
  );
});

test("the chosen account's own record is checked before each provider call", async () => {
  await prove(
    Effect.gen(function* drift() {
      const { seen, vault, ask } = yield* pool;
      vault.driftOnce();
      assert.notEqual(yield* ask, 200);
      assert.equal(seen.provider, 1);
    })
  );
});

// The stand-in store keeps no mark of a record, so each read asks it. With a
// mark, the pool learns this from the store's status, every 15 seconds at most.
test("an account whose record the store no longer gives out is refused at once", async () => {
  await prove(
    Effect.gen(function* refuseStore() {
      const { seen, vault, ask } = yield* pool;
      vault.limit(true, "auth_failed");
      assert.notEqual(yield* ask, 200);
      assert.equal(seen.provider, 1);
    })
  );
});

test("an administrator's disconnect takes the account out at once", async () => {
  await prove(
    Effect.gen(function* disconnect() {
      const { seen, config, ask } = yield* pool;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO pool_account_audit
        (id,pool,generation,account,operation,phase,disconnect_actor)
        VALUES (${randomUUID()},${config.pool},1,'one','account.retire','disconnecting','admin')`;
      assert.notEqual(yield* ask, 200);
      assert.equal(seen.provider, 1);
    })
  );
});

test("a model an administrator switches off is refused at once", async () => {
  await prove(
    Effect.gen(function* disable() {
      const { seen, config, ask } = yield* pool;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE gateway_route_state
        SET body=jsonb_set(body::jsonb,'{exclusions}',${JSON.stringify([
          { provider: route.provider, model: route.model },
        ])}::jsonb)::text WHERE pool=${config.pool}`;
      assert.equal(yield* ask, 404);
      assert.equal(seen.provider, 1);
    })
  );
});

test("a change through the pool drops the kept answers before the next request", async () => {
  await prove(
    Effect.gen(function* change() {
      const { seen, config, vault, ask } = yield* pool;
      const { checks, inventories } = seen;
      const next = { expected: vault.current(), value: envelope() };
      assert.equal(yield* post(config, next), 200);
      assert.equal(yield* ask, 200);
      assert.deepEqual(
        [seen.checks, seen.inventories],
        [checks + 1, inventories + 1]
      );
    })
  );
});

test("a disconnect through the pool drops the kept answer, whatever becomes of it", async () => {
  await Effect.runPromise(
    Effect.gen(function* disconnect() {
      const config = configFor(yield* directory);
      const { seen } = yield* sidecar(config);
      const { backend } = yield* vaultFixture;
      const still = yield* TestClock.make();
      yield* Effect.gen(function* runs() {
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
        yield* Effect.addFinalizer(() => runtime.fault);
        const active = yield* (yield* Deferred.await(ready)).activate(runtime);
        // No time passes for the kept answer.
        const check = active.restored.pipe(
          Effect.provideService(Clock.Clock, still)
        );
        assert.equal(yield* check, true);
        assert.equal(yield* check, true);
        assert.equal(seen.checks, 1);
        yield* active
          .disconnect("one", "admin", performance.now() + 2000)
          .pipe(Effect.exit);
        yield* check;
        assert.equal(seen.checks, 2);
      }).pipe(Effect.provide(backend));
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(20_000))
  );
});

test.each([
  { name: "a provider's 429", status: 429, headers: { "retry-after": "1" } },
  {
    name: "a refusal on quota",
    status: 503,
    headers: { "x-pool-refusal": "quota", "retry-after": "1" },
  },
])(
  "$name drops the inventory and keeps the check of the records",
  async ({ status, headers }) => {
    await prove(
      Effect.gen(function* refused() {
        const { seen, state, ask } = yield* pool;
        const { checks, inventories } = seen;
        state.refusal = { status, headers };
        assert.equal(yield* ask, status);
        // The second try looks for another account in a new inventory.
        assert.deepEqual(
          [seen.checks, seen.inventories],
          [checks, inventories + 1]
        );
      })
    );
  }
);

test("a refusal nobody can explain drops both kept answers", async () => {
  await prove(
    Effect.gen(function* unexplained() {
      const { seen, state, ask } = yield* pool;
      const { checks, inventories } = seen;
      state.refusal = { status: 503 };
      assert.equal(yield* ask, 502);
      state.refusal = undefined;
      assert.equal(yield* ask, 200);
      assert.deepEqual(
        [seen.checks, seen.inventories],
        [checks + 1, inventories + 1]
      );
    })
  );
});

// The record may be another one by now, which only a new check shows.
test("a refusal before the send drops both kept answers", async () => {
  await prove(
    Effect.gen(function* unsent() {
      const { seen, state, ask } = yield* pool;
      const { checks, inventories } = seen;
      state.refusal = { status: 503, headers: { "x-pool-unsent": "1" } };
      assert.equal(yield* ask, 503);
      state.refusal = undefined;
      assert.equal(yield* ask, 200);
      assert.deepEqual(
        [seen.checks, seen.inventories],
        [checks + 1, inventories + 1]
      );
    })
  );
});

// The proxy answers so when the request itself is broken. One caller who
// repeats it must not make everybody read the list again.
test("a request refused for what it asks keeps the answers for everybody else", async () => {
  await prove(
    Effect.gen(function* broken() {
      const { seen, state, ask } = yield* pool;
      const { checks, inventories } = seen;
      state.refusal = { status: 502 };
      for (let i = 0; i < 5; i += 1) {
        assert.equal(yield* ask, 502);
      }
      state.refusal = undefined;
      assert.equal(yield* ask, 200);
      assert.deepEqual([seen.checks, seen.inventories], [checks, inventories]);
    })
  );
});

test("a proxy that breaks off drops both kept answers", async () => {
  await prove(
    Effect.gen(function* broken() {
      const { seen, state, ask } = yield* pool;
      const { checks, inventories } = seen;
      state.silent = (call) => {
        call.destroy();
      };
      assert.equal(yield* ask, 502);
      state.silent = undefined;
      assert.equal(yield* ask, 200);
      assert.deepEqual(
        [seen.checks, seen.inventories],
        [checks + 1, inventories + 1]
      );
    })
  );
});

test("a caller who leaves keeps the answers for everybody else", async () => {
  await prove(
    Effect.gen(function* leaves() {
      const { seen, state, ask, send } = yield* pool;
      const { checks, inventories } = seen;
      const caller = new AbortController();
      const ended = Promise.withResolvers<undefined>();
      state.silent = (call) => {
        call.once("close", () => {
          ended.resolve(undefined);
        });
        caller.abort();
      };
      yield* Effect.promise(async () => {
        await assert.rejects(send(caller.signal), { name: "AbortError" });
        await ended.promise;
      });
      state.silent = undefined;
      assert.equal(yield* ask, 200);
      assert.deepEqual([seen.checks, seen.inventories], [checks, inventories]);
    })
  );
});

test("a line that drops after the turn leaves the request unsent and uncharged", async () => {
  await prove(
    Effect.gen(function* dropLine() {
      const { seen, vault, revocation, ask } = yield* pool;
      const sql = yield* SqlClient.SqlClient;
      const charged = sql`SELECT body::jsonb->'settled' AS settled,
        body::jsonb->'active' AS active FROM gateway_route_state`;
      const before = yield* charged;
      let verified = 0;
      Object.defineProperty(revocation, "revoked", {
        get: () => {
          verified += 1;
          // Access is asked twice at the door, then in the turn.
          vault.route.up = verified < 3;
          return false;
        },
      });
      assert.equal(yield* ask, 503);
      assert.equal(seen.provider, 1);
      assert.deepEqual(yield* charged, before);
    })
  );
});

test("a lease that paused in between drops the kept answers, however young", async () => {
  await prove(
    Effect.gen(function* pause() {
      const { seen, elapsed, scheduler, running, ask } = yield* poolWith({
        ttlMs: 30_000,
        renewMs: 5000,
        pauseMs: 10_000,
      });
      const session = yield* Effect.promise(
        async () =>
          await running.door.authorize(
            accessKey(),
            new AbortController().signal
          )
      );
      const renewed = session.waitForConfirmation;
      assert.ok(renewed);
      // The last renewal is ten seconds old after this and one more step.
      yield* elapsed.adjust(9400);
      assert.equal(yield* ask, 200);
      const { checks } = seen;
      yield* elapsed.adjust(100);
      const waiting = yield* Effect.forkChild(Effect.promise(renewed), {
        startImmediately: true,
      });
      yield* scheduler.adjust(5000);
      assert.equal(yield* Fiber.join(waiting), true);
      assert.equal(yield* ask, 200);
      assert.equal(seen.checks, checks + 1);
    })
  );
});
