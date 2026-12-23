// The real console checks and one real panel, served under Gateway's name for console_engine.mjs.
import { Effect, Layer } from "effect";

import {
  layer,
  runMain,
  serve,
} from "../../../../packages/iii-effect/src/index.ts";
import { consoleChecks } from "../../../../workers/gateway/src/managed/console.ts";
import { poolModeLive } from "../../../../workers/gateway/src/pool-handlers.ts";
import { TeamPool } from "../../../../workers/gateway/src/team-pool.ts";
import { teamPoolLive } from "../../../../workers/gateway/src/team/panel-pool.ts";

runMain(
  serve(...consoleChecks, poolModeLive("team"), teamPoolLive).pipe(
    Layer.provide(
      Layer.succeed(TeamPool, {
        current: Effect.succeed({ configured: true, ready: true } as const),
      })
    ),
    Layer.provide(layer({ name: "gateway", version: "0.0.0" }))
  )
);
