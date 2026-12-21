import { Effect, Semaphore } from "effect";
import type { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";

import type { ToolSources } from "./managed-tools.ts";

// Model admission probes egress through iii. Doing that per upload would
// disclose activity. Only the private Access and collector path uses this
// gate. It cannot supply an admission to the router, vault or proxy.
const capacity = 32;
export const toolGate = () => {
  const claims = Semaphore.makeUnsafe(capacity);
  const empty = claims.withPermits(capacity)(Effect.void);
  const bind = (
    runtime: Pick<
      StartedPoolRuntime,
      "fresh" | "isStopped" | "stopped" | "token"
    >,
    ready: () => boolean,
    access: ToolSources["access"],
    collector: ToolSources["collector"]
  ) => {
    const fresh = () => !runtime.isStopped() && runtime.fresh() && ready();
    return Effect.gen(function* bindTools() {
      const execute = Effect.runPromiseWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      const run: ToolSources["run"] = async (task, signal) =>
        await execute(
          check(runtime.token).pipe(
            Effect.andThen(() => (fresh() ? task : Effect.interrupt)),
            Effect.raceFirst(
              runtime.stopped.pipe(Effect.andThen(Effect.interrupt))
            ),
            claims.withPermits(1),
            privateSql
          ),
          { signal }
        );
      return { access, collector, run, fresh };
    });
  };
  return { bind, empty };
};
