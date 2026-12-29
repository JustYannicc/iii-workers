import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { OpenIncident, Signal } from "./incidents.ts";
import { minute } from "./page-quarters.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";

// The sampler reads at second one of each minute and Watch looks at second
// 15. A Watch that starts in between would find only readings from before
// its start and call the inventory missing before a reading was possible.
const firstReading = (startedAt: number) =>
  Math.floor((startedAt - 1000) / minute) * minute + minute + 1000;

// One wait until a reading succeeds, also across restarts. A pool that keeps
// restarting without a reading must still be told. The row sits beside the
// evaluation clocks: the time of the wait, or zero once a reading came.
const waitClock = "/start";
const claimWait = (now: number) =>
  Effect.gen(function* takeWait() {
    const sql = yield* SqlClient.SqlClient;
    const claimed =
      yield* sql`INSERT INTO watch_evaluation_clock (provider,at_ms) VALUES (${waitClock},${now})
      ON CONFLICT (provider) DO UPDATE SET at_ms = excluded.at_ms
      WHERE watch_evaluation_clock.at_ms = 0 RETURNING at_ms`;
    return claimed.length > 0;
  });

/** A reading of at least one account came. The next start may wait again. */
export const allowWait = SqlClient.SqlClient.use(
  (sql) =>
    sql`UPDATE watch_evaluation_clock SET at_ms = 0 WHERE provider = ${waitClock} AND at_ms > 0`
);

/**
 * Leaves out what would open an incident about readings from before this
 * start. An incident that is already open goes on as usual, and a failed
 * reading of the last two minutes is news of its own.
 */
export const afterStart = (
  elapsed: readonly Signal[],
  check: {
    readonly now: number;
    readonly startedAt: number | undefined;
    readonly capture: number | null;
    readonly incidents: readonly OpenIncident[];
  }
) =>
  Effect.gen(function* waitForReading() {
    const { now, startedAt, capture, incidents } = check;
    if (
      startedAt === undefined ||
      now >= firstReading(startedAt) ||
      (capture !== null && now - capture < DEFAULT_MAX_SAMPLE_GAP_MS)
    ) {
      return elapsed;
    }
    const known = elapsed.filter(
      (signal) =>
        signal.state === "unknown" ||
        incidents.some(
          (open) =>
            open.provider === signal.provider && open.kind === signal.kind
        )
    );
    return known.length === elapsed.length || !(yield* claimWait(now))
      ? elapsed
      : known;
  });
