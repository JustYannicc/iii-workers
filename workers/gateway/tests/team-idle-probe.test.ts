import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Clock, Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { shareInventory } from "../src/routing/router.ts";
import { idleProbe, nextProbe } from "../src/team/idle-probe.ts";
import { route } from "./team-dispatch-fixture.ts";
import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const live = {
  isStopped: () => false,
  fresh: () => true,
  run: <A, E, R>(body: Effect.Effect<A, E, R>) => body,
};

test("a lease starts cold, probes at :35 and skips missed minutes and recent reads", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const observed: number[] = [];
      let completed: number | undefined;
      const ledger = { healthy: false };
      const inventory = {
        lastSuccessAt: () => completed,
        read: Effect.gen(function* read() {
          observed.push(yield* Clock.currentTimeMillis);
          if (observed.length === 1) {
            return yield* Effect.fail("unavailable");
          }
          if (observed.length === 2) {
            yield* Effect.sleep(75_000);
          }
        }),
      };
      yield* TestClock.setTime(0);
      const task = yield* Effect.forkChild(
        idleProbe(live, inventory, () => false, ledger, new Set()),
        { startImmediately: true }
      );
      assert.deepEqual(observed, []);
      ledger.healthy = true;
      yield* TestClock.setTime(100);
      assert.deepEqual(observed, [100]);
      yield* TestClock.setTime(154_999);
      assert.deepEqual(observed, [100, 35_000]);
      completed = 140_001;
      yield* TestClock.setTime(155_000);
      assert.deepEqual(observed, [100, 35_000]);
      completed = 200_000;
      yield* TestClock.setTime(215_000);
      assert.deepEqual(observed, [100, 35_000, 215_000]);
      yield* Fiber.interrupt(task);
      assert.equal(nextProbe(35_000), 95_000);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test.each(["expired", "draining", "lost"])(
  "no scheduled read starts when the writer is %s",
  async (state) => {
    await Effect.runPromise(
      Effect.gen(function* exercise() {
        const check = yield* Deferred.make<undefined>();
        const proceed = yield* Deferred.make<undefined>();
        let closed = false;
        let calls = 0;
        const runtime = {
          isStopped: () => closed && state === "lost",
          fresh: () => !(closed && state === "expired"),
          run: <A, E, R>(body: Effect.Effect<A, E, R>) =>
            Deferred.succeed(check, undefined).pipe(
              Effect.andThen(Deferred.await(proceed)),
              Effect.andThen(body)
            ),
        };
        const task = yield* Effect.forkChild(
          idleProbe(
            runtime,
            {
              lastSuccessAt: () => 1,
              read: Effect.sync(() => {
                calls += 1;
              }),
            },
            () => closed && state === "draining",
            { healthy: true },
            new Set()
          )
        );
        yield* Deferred.await(check);
        closed = true;
        yield* Deferred.succeed(proceed, undefined);
        yield* TestClock.adjust(120_000);
        assert.equal(calls, 0);
        yield* Fiber.interrupt(task);
      }).pipe(Effect.provide(TestClock.layer()))
    );
  }
);

test("admission joins a running idle probe and a planned stop lets the read finish", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const started = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      let calls = 0;
      let closing = false;
      const inventory = shareInventory(
        Effect.gen(function* read() {
          calls += 1;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return [];
        })
      );
      const task = yield* Effect.forkChild(
        idleProbe(live, inventory, () => closing, { healthy: true }, new Set())
      );
      yield* Deferred.await(started);
      const admission = yield* Effect.forkChild(inventory.read, {
        startImmediately: true,
      });
      closing = true;
      yield* Deferred.succeed(release, undefined);
      assert.deepEqual(yield* Fiber.join(admission), []);
      yield* Fiber.join(task);
      assert.equal(calls, 1);
    })
  );
});

test("a newly activated managed writer reads inventory without a client request", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const config = configFor(yield* directory);
      const arrived = Promise.withResolvers<undefined>();
      const server = createServer((req, res) => {
        req.resume();
        switch (req.url ?? "") {
          case "/accounting": {
            res.end("[]");
            break;
          }
          case "/vault-ready": {
            res.end(JSON.stringify(config.slots));
            break;
          }
          case "/inventory": {
            res.end(JSON.stringify([route]));
            arrived.resolve(undefined);
            break;
          }
          default: {
            res.writeHead(404).end();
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
      const active = yield* owner(config, yield* vaultFixture, 1);
      yield* active.scheduler.adjust(100);
      yield* Effect.promise(async () => {
        await arrived.promise;
      });
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
