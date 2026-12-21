import type { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Exit, Scope } from "effect";

// One physical session for a bounded job, or for a sampler that must prove
// its database again on reconnect. The worker supplies its own pinned driver.
export const managedSession = (
  driver: Pick<typeof PgClient, "makeClient" | "layerFrom">,
  budgetMs: number,
  options: Omit<
    Parameters<typeof PgClient.makeClient<never>>[0],
    "onAcquire" | "acquireForStream"
  >
) =>
  driver.layerFrom(
    Effect.gen(function* openSession() {
      const connection = yield* Scope.fork(yield* Effect.scope);
      // onAcquire runs once per standalone statement or outer transaction.
      // Its scope lasts through COMMIT and ROLLBACK. A frozen server cannot
      // enforce its timeouts, so close the driver's scope from another fiber.
      const onAcquire = Effect.sleep(budgetMs).pipe(
        Effect.andThen(Scope.close(connection, Exit.void)),
        Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
        Effect.forkScoped({ startImmediately: true }),
        Effect.asVoid
      );
      return yield* driver
        .makeClient({ ...options, onAcquire })
        .pipe(Scope.provide(connection));
    })
  );
