import assert from "node:assert/strict";

import { registerService } from "connect/contracts";
import { Deferred, Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";
import { CONTRACT, register } from "web-sessions/contracts";

import manifest from "../package.json" with { type: "json" };
import { ServiceFailed, watchingLists } from "../src/contracts.ts";
import { home, login } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { watchLater } from "../src/site.ts";
import { live } from "../src/worker.ts";
import { start } from "./harness.ts";

test("the production layer registers both the service and its site", async () => {
  const [service, site] = await Effect.runPromise(
    Effect.gen(function* registrations() {
      const connected =
        yield* Deferred.make<typeof registerService.input.Type>();
      const registered = yield* Deferred.make<typeof register.input.Type>();
      const registries = serve(
        implement(registerService, (input) =>
          Deferred.succeed(connected, input).pipe(
            Effect.as({ service: input.id, sign_in_url: "" })
          )
        ),
        implement(register, (input) =>
          Deferred.succeed(registered, input).pipe(
            Effect.as({ site: input.id, contract: CONTRACT })
          )
        )
      );
      const application = live.pipe(
        Layer.provide(settings.of({ include_podcasts: true })),
        Layer.provide(registries),
        Layer.provide(testLayer({ name: manifest.name }))
      );
      return yield* Effect.all([
        Deferred.await(connected),
        Deferred.await(registered),
      ]).pipe(Effect.provide(application), Effect.timeout("2 seconds"));
    })
  );
  assert.deepEqual(manifest.connections.needs, ["account", "sign_in_by_hand"]);
  assert.equal(service.name, "Nebula");
  assert.equal(service.id, manifest.name);
  assert.equal(site.id, manifest.name);
  assert.deepEqual(service.auth, { site: site.id, type: "web_session" });
  assert.ok(!("connecting" in service));
  assert.equal(site.sign_in?.path, login);
  assert.deepEqual(site.origins, [home]);
  assert.ok(site.pages.includes(watchLater.path));
});

test("Connect rejects an unknown or disconnected account before a tab opens", async ({
  onTestFinished,
}) => {
  const h = await start({});
  onTestFinished(h.close);
  const unknown = await h.run(call(watchingLists, { account: "unknown" }));
  assert.ok(
    unknown._tag === "Failure" && unknown.failure instanceof ServiceFailed
  );
  assert.equal(unknown.failure.code, "account_not_found");
  const disconnected = await h.run(
    call(watchingLists, { account: "disconnected" })
  );
  assert.ok(
    disconnected._tag === "Failure" &&
      disconnected.failure instanceof ServiceFailed
  );
  assert.equal(disconnected.failure.code, "sign_in_required");
  assert.ok(disconnected.failure.sign_in_url !== undefined);
  assert.deepEqual(h.seen, []);
});
