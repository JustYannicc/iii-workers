import { Effect } from "effect";
import { constUndefined } from "effect/Function";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { observeUsageSeals } from "./incidents.ts";
import { Publishing } from "./notice.ts";
import { boundary, quarter } from "./page-quarters.ts";

interface Evidence {
  readonly now: number;
  readonly started: number;
  readonly last: number | null;
}

// Six missing quarters put the oldest close 75 minutes behind us.
// Ledger allows 65 minutes for a request, settlement and the final flush.
export const sealStatus = ({ now, started, last }: Evidence) => {
  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(started) ||
    started <= 0 ||
    started > now ||
    (last !== null &&
      (!Number.isSafeInteger(last) ||
        last % quarter !== 0 ||
        last >= boundary(now)))
  ) {
    return;
  }
  // The opening quarter belongs to neither writer. An old seal cannot
  // shorten the successor's grace period or count towards recovery.
  const first = boundary(started) + quarter;
  const current = last !== null && last >= first;
  const since = current ? last + quarter : first;
  if (boundary(now) - since >= 6 * quarter) {
    return { since };
  }
  return current ? { since: null } : undefined;
};

const evidence = ({ pool, owner, generation }: Generation) =>
  Effect.gen(function* readSeals() {
    const sql = yield* SqlClient.SqlClient;
    // Use the mode publication as a conservative start of service. Its
    // timestamp changes with the generation, even on automatic replacement.
    // A missed renewal leaves a 30-second managed lease valid while the
    // writer pauses. Require renewal within the last five seconds.
    const rows = yield* sql<Evidence>`
      SELECT floor(extract(epoch FROM statement_timestamp()) * 1000)::float8 AS now,
        m.since_ms::float8 AS started,
        (SELECT max(bucket) FROM ledger_intervals)::float8 AS last
      FROM pool_watch.pool_sampling_mode m JOIN pool_leases l USING (pool, owner, generation)
      WHERE l.pool=${pool} AND l.owner=${owner} AND l.generation=${generation}
        AND l.expires_at > clock_timestamp() + interval '25 seconds'
        AND m.mode IN ('expected','off','snapshot_only')
      LIMIT 2`;
    return rows.length === 1 ? rows[0] : undefined;
  });

// Independent of quota sampling and planning. Bound the extra read and
// release the lease lock before the next monitor task.
export const checkUsageSeals = (
  token: Generation,
  at: number,
  publish: boolean
) =>
  fenced(
    token,
    Effect.gen(function* checkSeals() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SET LOCAL statement_timeout = '750ms'`;
      // Older installations can lack the mode view. No observation is
      // safer than inferring the writer's age from a previous generation.
      const row = yield* sql
        .withTransaction(evidence(token))
        .pipe(Effect.orElseSucceed(constUndefined));
      const status = row && sealStatus(row);
      if (status) {
        yield* observeUsageSeals(at, status.since).pipe(
          Effect.provideService(
            Publishing,
            publish ? { sealsSince: status.since } : null
          )
        );
      }
    })
  );
