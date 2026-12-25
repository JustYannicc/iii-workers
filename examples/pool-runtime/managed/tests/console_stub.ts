// The real console checks and everything a managed Gateway serves, served under Gateway's name for console_engine.mjs.
import { Effect, Layer } from "effect";

import {
  layer,
  runMain,
  serve,
} from "../../../../packages/iii-effect/src/index.ts";
import { consoleChecks } from "../../../../workers/gateway/src/managed/console.ts";
import { workerOptions } from "../../../../workers/gateway/src/managed/worker-options.ts";
import { managedFunctions } from "../../../../workers/gateway/src/served.ts";
import { TeamPool } from "../../../../workers/gateway/src/team-pool.ts";

runMain(
  serve(...consoleChecks, ...managedFunctions()).pipe(
    Layer.provide(
      Layer.succeed(TeamPool, {
        current: Effect.succeed({ configured: true, ready: true } as const),
      })
    ),
    Layer.provide(
      layer({
        ...workerOptions({ console: true, page: "team" }),
        description: "Gateway's console checks and panels.",
        name: "gateway",
        version: "0.0.0",
      })
    )
  )
);
