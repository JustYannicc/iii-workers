// The managed runtime's side of Watch's grant coordinator. Managed mode only:
// the ordinary Gateway's entry (src/index.ts) must never reach this module,
// since it brings Watch's grant code into the bundle.
import { Clock, Effect } from "effect";
import type { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import type { PoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";
import { answering } from "iii-effect-adapters/questions";
import type { Questions } from "iii-effect-adapters/questions";
import {
  grantPhases,
  grantQuestions,
  migrateGrantStore,
  recoverGrantAttempts,
  sweepGrantDrains,
  watchExclusions,
} from "watch/grants";
import type { GrantDrain } from "watch/grants";

import { journalExclusions } from "../proxy/account-audit.ts";
import { liveHolds } from "../routing/drain.ts";
import type { Exclusion, RouterOptions } from "../routing/types.ts";
import {
  findGrantStore,
  noGrantStore,
  requireNoGrantStore,
  requirePriorJournal,
} from "./grant-recovery.ts";

/** How often expired drains whose waiter stopped are abandoned. */
export const SWEEP_MS = 5000;

type Sql = SqlClient.SqlClient;

export interface GrantWiring {
  /** Watch's exclusion feed, joined with the journal's; absent without a store. */
  readonly feed?: NonNullable<RouterOptions["grantExclusions"]>;
  /** Without a store: refuse admission once one appears. */
  readonly admissionCheck?: NonNullable<RouterOptions["admissionCheck"]>;
  /** What an admission and a last check ask of the grant store, either way. */
  readonly questions: Questions<
    readonly Exclusion[],
    unknown,
    SqlClient.SqlClient
  >;
  /** Run before the vault reports restored. */
  readonly restored: Effect.Effect<void, unknown, Sql>;
  /** Run after routing's initialize, with this generation's lease. */
  readonly recover: Effect.Effect<void, unknown, Sql>;
  /** Abandons expired drains now and then, each sweep inside the runtime's
   * `run`, until the runtime stops. Logs nothing. */
  readonly sweep: (
    runtime: Pick<PoolRuntime, "run" | "stopped">
  ) => Effect.Effect<void, never, Sql>;
  /** What a redemption drains with; absent without a store. */
  readonly drain?: GrantDrain;
  /** Read active attempts at swap reservation, without marking the router feed. */
  readonly phases?: typeof grantPhases;
}

const noStore: GrantWiring = {
  admissionCheck: requireNoGrantStore,
  questions: answering(noGrantStore, () => []),
  restored: requireNoGrantStore,
  recover: Effect.void,
  sweep: () => Effect.void,
};

/**
 * Before routing is created, under this generation's lease. A pool with no
 * grant store runs as before, refusing admission if one appears. With one,
 * the store is migrated now, its feed joins the journal's, attempts an older
 * generation left are recovered after initialize, and expired drains are
 * swept. The grant drain bound is the vault's, below two minutes.
 */
export const wireGrants = (
  token: Generation,
  options: { readonly accounts: readonly string[]; readonly drainMs: number }
) =>
  Effect.gen(function* openGrants() {
    if (!(yield* findGrantStore)) {
      return noStore;
    }
    yield* fenced(
      token,
      migrateGrantStore.pipe(Effect.andThen(requirePriorJournal))
    ).pipe(privateSql);
    const lease = { ...token };
    const recover = Clock.currentTimeMillis.pipe(
      Effect.flatMap((at) => recoverGrantAttempts(lease, at)),
      Effect.asVoid
    );
    const sweep = (runtime: Pick<PoolRuntime, "run" | "stopped">) =>
      Effect.raceFirst(
        Effect.sleep(SWEEP_MS).pipe(
          Effect.andThen(Clock.currentTimeMillis),
          Effect.flatMap((at) => runtime.run(sweepGrantDrains(lease, at))),
          privateSql,
          // Swallowed on purpose (privateSql has made a defect a failure, so
          // the loop outlives it): the next tick sweeps again, and a log line
          // would say when a drain's bound passed.
          Effect.ignore,
          Effect.forever
        ),
        runtime.stopped
      );
    const wiring: GrantWiring = {
      feed: watchExclusions({ pool: lease.pool, generation: lease.generation }),
      questions: grantQuestions(lease),
      // Readiness reads the store as routing finds it, beside the route
      // state and without row security, discarding what it read.
      restored: grantPhases(lease.pool).pipe(Effect.asVoid),
      recover,
      sweep,
      phases: grantPhases,
      drain: {
        journalExclusions,
        accounts: options.accounts,
        liveHolds,
        drainMs: options.drainMs,
      },
    };
    return wiring;
  });
