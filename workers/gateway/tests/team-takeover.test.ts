import assert from "node:assert/strict";

import { Effect } from "effect";
import { test, vi } from "vitest";

import * as dispatch from "../src/team/dispatch.ts";
import { owner, accessKey } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { takeover, proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

test("renewal refusal aborts the proxy and client before lease expiry and the next vault swap", async () => {
  await Effect.runPromise(takeover(false).pipe(Effect.provide(postgres)));
});

test("an owner frozen across a successor swap discards the old stream on resume", async () => {
  await Effect.runPromise(takeover(true).pipe(Effect.provide(postgres)));
});

test("the managed door cancels a caller and stops serving during an Access check", async () => {
  // Observe the actual callbacks passed to dispatch. Keep the implementation
  // intact so all requests still pass through the managed door.
  const observed = vi.spyOn(dispatch, "authorization");
  try {
    await Effect.runPromise(
      Effect.gen(function* managedDoor() {
        const config = configFor(yield* directory);
        const proxy = yield* proxySocket(config);
        const active = yield* owner(config, yield* vaultFixture, 1);
        const { door, status } = active;
        const services = observed.mock.calls[0]?.[0];
        assert.ok(services);
        assert.equal(services.stopped(), false);
        const { signal } = new AbortController();
        const auth = yield* Effect.promise(
          async () => await door.authorize(accessKey(), signal)
        );
        yield* Effect.promise(async () => {
          const models = await auth.discover(signal);
          assert.equal(models.length, 1);
          await assert.rejects(auth.discover(AbortSignal.abort()));
          assert.equal(await door.health("/readyz"), true);
        });
        const challenge = active.pauseAccess();
        const checking = door.health("/readyz");
        const answer = yield* Effect.promise(async () => await challenge);
        yield* services.fault("settlement_failed");
        assert.equal(services.stopped(), true);
        answer();
        assert.equal(yield* Effect.promise(async () => await checking), false);
        yield* active.stopped;
        assert.equal(status.draining, true);
        assert.equal(
          yield* Effect.promise(async () => await door.health("/livez")),
          true
        );
        assert.equal(
          yield* Effect.promise(async () => await door.health("/readyz")),
          false
        );
        assert.deepEqual(proxy.attempts, []);
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(6500))
    );
  } finally {
    observed.mockRestore();
  }
});

test("dispatch cannot discover models while the managed vault is unavailable", async () => {
  await Effect.runPromise(
    Effect.gen(function* restoration() {
      const config = configFor(yield* directory);
      const proxy = yield* proxySocket(config);
      const active = yield* owner(config, yield* vaultFixture, 1);
      const { signal } = new AbortController();
      const auth = yield* Effect.promise(
        async () => await active.door.authorize(accessKey(), signal)
      );
      const models = yield* Effect.promise(
        async () => await auth.discover(signal)
      );
      assert.equal(models.length, 1);
      proxy.unavailable();
      yield* active.elapsed.adjust(500);
      yield* Effect.promise(async () => {
        await assert.rejects(auth.discover(signal), {
          name: "TeamUnavailable",
        });
      });
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(6500))
  );
});
