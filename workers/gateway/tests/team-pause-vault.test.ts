import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Deferred, Effect, Fiber, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

test("a suspended writer opens no inventory, sign-in or disconnect request on the proxy socket", async () => {
  await Effect.runPromise(
    Effect.gen(function* gated() {
      const config = configFor(yield* directory);
      const paths: string[] = [];
      const server = createServer((req, res) => {
        paths.push(req.url ?? "");
        req.resume();
        res.writeHead(200, { "content-type": "application/json" }).end("[]");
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
      let current = false;
      const proxy = proxyClient(
        config.proxySocket,
        Redacted.value(config.credentials),
        config.slots,
        () => current
      );
      yield* Effect.promise(async () => {
        await assert.rejects(proxy.inventory());
        await assert.rejects(proxy.signIn("one", "session"));
        const { signal } = new AbortController();
        assert.equal(await proxy.supportsDisconnect(signal), false);
        await assert.rejects(proxy.signInPending("one", signal));
        await assert.rejects(proxy.forget("one", signal));
        assert.deepEqual(paths, []);
        current = true;
        const closed = Promise.withResolvers<number>();
        server.once("connection", (connection) => {
          connection.once("close", () => {
            closed.resolve(connection.bytesRead);
          });
        });
        const queued = proxy.dispatch(
          { id: "ticket", account: "one", provider: "lab", model: "version" },
          "/v1/responses",
          Buffer.from("{}")
        );
        // The request exists, but its private socket has not connected.
        current = false;
        await assert.rejects(queued);
        assert.equal(await closed.promise, 0);
        assert.deepEqual(paths, []);
        current = true;
        assert.deepEqual(await proxy.inventory(), []);
        assert.deepEqual(paths, ["/inventory"]);
      });
    }).pipe(Effect.scoped)
  );
});

test("renewal releases a parked refresh commit exactly once and reopens vault admission", async () => {
  await Effect.runPromise(
    Effect.gen(function* continuation() {
      const config = {
        ...configFor(yield* directory),
        ttlMs: 30_000,
        renewMs: 5000,
        pauseMs: 10_000,
      };
      const vault = yield* vaultFixture;
      yield* proxySocket(config);
      const observed = yield* Deferred.make<BigInt64Array>();
      const first = yield* owner(config, vault, 1, (runtime) => {
        assert.ok(runtime.confirmation);
        return Deferred.succeed(observed, runtime.confirmation).pipe(
          Effect.andThen(Effect.never)
        );
      });
      const deadline = yield* Deferred.await(observed);
      assert.ok(Atomics.load(deadline, 0) > 0n);
      const claim = { expected: vault.current(), value: envelope() };
      assert.equal(yield* post(config, claim, "claim"), 200);
      const sql = yield* SqlClient.SqlClient;
      const ready = yield* Deferred.make<undefined>();
      const busy = yield* Effect.forkChild(
        sql.reserve.pipe(
          Effect.andThen(Deferred.succeed(ready, undefined)),
          Effect.andThen(Effect.never),
          Effect.scoped
        )
      );
      yield* Deferred.await(ready);
      yield* first.elapsed.adjust(10_000);
      assert.equal(yield* post(config), 403);
      assert.equal(
        yield* post(config, { expected: claim.value, value: envelope() }),
        403
      );
      const commit = { expected: claim.value, value: envelope() };
      const pending = yield* Effect.forkChild(post(config, commit, "commit"), {
        startImmediately: true,
      });
      yield* waitFor(
        "commit waiting for renewal",
        () => Atomics.load(deadline, 0) === 0n
      );
      assert.equal(vault.swaps(), 1);
      assert.equal(pending.pollUnsafe(), undefined);
      yield* Fiber.interrupt(busy);
      yield* first.scheduler.adjust(5000);
      assert.equal(yield* Fiber.join(pending), 200);
      assert.equal(vault.swaps(), 2);
      assert.equal(vault.current(), commit.value);
      assert.equal(yield* post(config), 200);
      assert.equal(yield* post(config, commit, "commit"), 403);
      assert.equal(vault.swaps(), 2);
      yield* Fiber.interrupt(first.service);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("suspending during the last vault metadata read prevents the swap", async () => {
  await Effect.runPromise(
    Effect.gen(function* late() {
      const config = {
        ...configFor(yield* directory),
        ttlMs: 30_000,
        renewMs: 5000,
        pauseMs: 10_000,
      };
      const vault = yield* vaultFixture;
      yield* proxySocket(config);
      const first = yield* owner(config, vault, 1);
      vault.pauseBeforeSwap();
      const pending = yield* Effect.forkChild(
        post(config, { expected: vault.current(), value: envelope() })
      );
      yield* Deferred.await(vault.entered);
      yield* first.elapsed.adjust(10_000);
      yield* Deferred.succeed(vault.resume, undefined);
      assert.equal(vault.swaps(), 0);
      yield* first.scheduler.adjust(5000);
      assert.equal(yield* Fiber.join(pending), 403);
      assert.equal(vault.swaps(), 0);
      yield* Fiber.interrupt(first.service);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
