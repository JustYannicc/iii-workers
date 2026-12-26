// What one check for everybody may and may not hide. The door, the router, the
// vault socket, the journal and the lease are real. The sidecar is a stand-in
// that reads its own account's record before each provider call, as it does.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

import { Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import type { TeamConfig } from "../src/team/config.ts";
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

const sidecar = (config: TeamConfig) =>
  Effect.gen(function* serveSidecar() {
    const seen = { checks: 0, inventories: 0, provider: 0 };
    const state = { ready: true };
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
      if ((await Effect.runPromise(post(config))) !== 200) {
        return;
      }
      seen.provider += 1;
      return { usage: { input_tokens: 1, output_tokens: 1 } };
    };
    const reply = async (path: string | undefined, res: ServerResponse) => {
      const body = await answer(path);
      res
        .writeHead(body ? 200 : 503, { "content-type": "application/json" })
        .end(JSON.stringify(body ?? {}));
    };
    const server = createServer((req, res) => {
      req.resume();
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
    const ask = Effect.promise(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: route.model }),
      });
      await response.arrayBuffer();
      return response.status;
    });
    // Starts a new half second: the kept answers are too old from here on.
    yield* running.elapsed.adjust(500);
    assert.equal(yield* ask, 200);
    assert.equal(proxy.seen.provider, 1);
    return { ...proxy, ...running, running, config, vault, revocation, ask };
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

test("a store that takes the pool's access away is refused at once by the account's own read", async () => {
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
