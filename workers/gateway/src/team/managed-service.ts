import { Effect, Fiber } from "effect";
import type { SqlClient } from "effect/sql";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";

import type { TeamConfig } from "./config.ts";

type ServiceConfig = Pick<TeamConfig, "database" | "renewMs"> &
  Partial<Pick<TeamConfig, "auditHealth">>;

export type ManagedService<
  C extends ServiceConfig = ServiceConfig,
  R = never,
> = (
  owner: Pick<
    StartedPoolRuntime,
    "token" | "fresh" | "isStopped" | "confirmation"
  > & {
    readonly run: (
      task: Effect.Effect<void, unknown>
    ) => Effect.Effect<void, unknown>;
  },
  config: C
) => Effect.Effect<void, never, R>;

export type PoolService = ManagedService<TeamConfig, SqlClient.SqlClient>;

// Only for optional observations. The service must check fresh immediately
// before signing or publishing. It never owns a request or a usage write.
export const startService = <C extends ServiceConfig, R>(
  service: ManagedService<C, R>,
  runtime: StartedPoolRuntime,
  config: C
) =>
  Effect.gen(function* startObservation() {
    let closing = false;
    const stopped = () => closing || runtime.isStopped();
    const owner: Parameters<ManagedService>[0] = {
      token: runtime.token,
      ...(runtime.confirmation && { confirmation: runtime.confirmation }),
      fresh: () => !closing && runtime.fresh(),
      isStopped: stopped,
      // Track the wait, but keep cancellation cleanup in the service scope.
      // The last seal must not wait for the observer's connections to close.
      run: (task) =>
        Effect.suspend(() =>
          stopped()
            ? Effect.interrupt
            : Effect.scoped(
                runtime.run(
                  Effect.forkScoped(
                    Effect.suspend(() => (stopped() ? Effect.interrupt : task))
                  ).pipe(Effect.flatMap(Fiber.join))
                )
              )
        ),
    };
    const fiber = yield* Effect.forkScoped(service(owner, config));
    return () => {
      closing = true;
      fiber.interruptUnsafe();
    };
  });
