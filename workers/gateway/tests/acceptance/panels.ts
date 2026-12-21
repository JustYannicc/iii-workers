// pnpm exec node workers/gateway/tests/acceptance/panels.ts
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, layer, serve } from "iii-effect";

import { teamUsage } from "../../src/contracts.ts";
import { teamForecastLive } from "../../src/team/panel-forecast.ts";
import { teamGaugesLive } from "../../src/team/panel-gauges.ts";
import { teamHealthLive } from "../../src/team/panel-health.ts";
import { teamPoolLive } from "../../src/team/panel-pool.ts";
import { teamToolsLive } from "../../src/team/panel-tools.ts";
import { teamUsageLive } from "../../src/team/panel-usage.ts";
import {
  TeamNotConfigured,
  teamForecast,
  teamGauges,
  teamHealth,
  teamPool,
  teamTools,
} from "../../src/team/panels-contract.ts";
import { notConfigured } from "../../src/team/pending-sources.ts";
import { scratch } from "./scratch.ts";

await using scope = new AsyncDisposableStack();
const { url } = await scratch(scope, {});
const gateway = serve(
  teamPoolLive,
  teamGaugesLive,
  teamHealthLive,
  teamToolsLive,
  teamUsageLive,
  teamForecastLive
).pipe(
  Layer.provide(notConfigured),
  Layer.provideMerge(
    layer({
      url,
      name: "gateway",
      version: "0.0.0",
      description: "Team panel reads",
      telemetry: false,
    })
  )
);

// Force the gateway's own calls over the socket. Only a decoded and admitted
// read can reach the unconfigured team check. No source workers are needed.
const remote = { dispatch: "remote" } as const;
const failures = await Effect.runPromise(
  Effect.all([
    Effect.flip(call(teamGauges, {}, remote)),
    Effect.flip(call(teamPool, {}, remote)),
    Effect.flip(call(teamHealth, {}, remote)),
    Effect.flip(call(teamTools, {}, remote)),
    Effect.flip(call(teamUsage, { days: 7 }, remote)),
    Effect.flip(call(teamForecast, { teamSizes: [8] }, remote)),
  ]).pipe(Effect.provide(gateway))
);
for (const failure of failures) {
  assert.ok(failure instanceof TeamNotConfigured);
}
