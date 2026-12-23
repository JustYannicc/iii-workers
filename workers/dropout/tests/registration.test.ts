import assert from "node:assert/strict";

import { registerService } from "connect/contracts";
import { Deferred, Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";
import {
  CONTRACT,
  register,
  registrationContract,
} from "web-sessions/contracts";

import manifest from "../package.json" with { type: "json" };
import { application } from "../src/functions.ts";
import { web } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { dropout, login } from "../src/site.ts";

test("starting the worker registers the matching service and site", async () => {
  const [service, site] = await Effect.runPromise(
    Effect.gen(function* registration() {
      const serviceSeen =
        yield* Deferred.make<typeof registerService.input.Type>();
      const siteSeen = yield* Deferred.make<typeof register.input.Type>();
      const registries = serve(
        implement(registerService, (given) =>
          Deferred.succeed(serviceSeen, given).pipe(
            Effect.as({ service: given.id, sign_in_url: "" })
          )
        ),
        implement(register, (given) =>
          Deferred.succeed(siteSeen, given).pipe(
            Effect.as({ site: given.id, contract: CONTRACT })
          )
        )
      );
      const worker = application.pipe(
        Layer.provide(settings.of({ profiles: {} })),
        Layer.provide(registries),
        Layer.provide(testLayer({ name: manifest.name }))
      );
      return yield* Effect.all([
        Deferred.await(serviceSeen),
        Deferred.await(siteSeen),
      ]).pipe(Effect.provide(worker), Effect.scoped);
    })
  );
  assert.deepEqual(service, web.service);
  assert.equal(service.id, "dropout");
  assert.equal(service.name, "Dropout");
  assert.equal(service.connecting, undefined);
  assert.equal(service.vendor_site, "https://www.dropout.tv");
  assert.deepEqual(site, {
    ...dropout.site,
    contract: registrationContract(dropout.site),
  });
  assert.deepEqual(service.auth, {
    site: site.id,
    type: "web_session",
  });
  assert.equal(site.sign_in?.path, login);
  assert.deepEqual(manifest.connections.needs, ["account", "sign_in_by_hand"]);
});

test("with a viewer profile set, the sign-in waits for the person's own button", async () => {
  const site = await Effect.runPromise(
    Effect.gen(function* registration() {
      const seen = yield* Deferred.make<typeof register.input.Type>();
      const worker = application.pipe(
        Layer.provide(settings.of({ profiles: { home: "Kids" } })),
        Layer.provide(
          serve(
            implement(registerService, (given) =>
              Effect.succeed({ service: given.id, sign_in_url: "" })
            ),
            implement(register, (given) =>
              Deferred.succeed(seen, given).pipe(
                Effect.as({ site: given.id, contract: CONTRACT })
              )
            )
          )
        ),
        Layer.provide(testLayer({ name: manifest.name }))
      );
      return yield* Deferred.await(seen).pipe(
        Effect.provide(worker),
        Effect.scoped
      );
    })
  );
  assert.equal(site.ends_by_hand, true);
});
