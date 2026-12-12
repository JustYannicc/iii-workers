// The egress route comes from the worker's environment, ASVZ_EGRESS_ROUTE: the machine operator's
// choice. Unset, empty or not a route's name, nothing is sent.
import assert from "node:assert/strict";
import { test } from "node:test";

import { ConfigProvider, Effect, Layer } from "effect";

import { ExitNodeRequired } from "../src/contracts.ts";
import { routeName } from "../src/egress.ts";
import { egressRouteFromEnvironment } from "../src/route.ts";

const routeWith = async (env: Record<string, string>) =>
  await Effect.runPromise(
    Effect.result(routeName).pipe(
      Effect.provide(
        egressRouteFromEnvironment.pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))
        )
      )
    )
  );

await test("the route is the one the worker's environment names", async () => {
  const named = await routeWith({ ASVZ_EGRESS_ROUTE: " home " });
  assert.ok(named._tag === "Success", JSON.stringify(named));
  assert.equal(named.success, "home");
});

await test("unset, empty or not a route's name, every call is refused with ExitNodeRequired", async () => {
  const results = await Promise.all(
    [{}, { ASVZ_EGRESS_ROUTE: "" }, { ASVZ_EGRESS_ROUTE: "Home Route" }].map(
      routeWith
    )
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ExitNodeRequired,
      JSON.stringify(result)
    );
    assert.equal(result.failure.variable, "ASVZ_EGRESS_ROUTE");
  }
});
