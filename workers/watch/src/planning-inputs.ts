import { planningEnrollment } from "access/queries";
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { maxStageSize } from "health-contract/forecast-view";
import { operations } from "ledger/queries";

import { providersOf } from "./capture-format.ts";
import { WatchUnavailable } from "./failure.ts";
import { forecastLimitAt } from "./forecast-size.ts";
import { quarter } from "./page-quarters.ts";
import { readPolicy } from "./policy.ts";
import { planningReadings, PlanTooLarge } from "./stored-reading.ts";

const day = 86_400_000;
const horizon = 36 * day;
const mib = 1024 * 1024;

// PostgreSQL's driver buffers complete replies outside V8's heap. Check
// sizes in the very snapshot the owners' readers will use. Enrollment
// includes the last change before the range for each team still in force.
const checkSizes = (from: number, to: number, now: number) =>
  Effect.gen(function* guardInputs() {
    const sql = yield* SqlClient.SqlClient;
    const [sizes] = yield* sql<{ fits: boolean }>`
      WITH history AS (
        SELECT team, at_ms,
          lead(at_ms) OVER (PARTITION BY team ORDER BY at_ms) AS next_ms
        FROM access_enrollment
      )
      SELECT
        (SELECT count(*) <= 65536 AND coalesce(sum(octet_length(team)),0) <= ${16 * mib}
          FROM history WHERE (next_ms IS NULL OR next_ms > ${from}) AND at_ms <= ${now})
        AND (SELECT count(*) <= ${horizon / quarter}
          AND coalesce(sum(octet_length(certificate::text)::bigint + octet_length(cells::text)),0) <= ${96 * mib}
          FROM ledger_intervals WHERE bucket >= ${from} AND bucket < ${to})
        AND NOT EXISTS (SELECT 1 FROM watch_policy WHERE id=1 AND octet_length(policy) > ${mib})
        AS fits`;
    if (sizes?.fits !== true) {
      return yield* new PlanTooLarge({ limit: "inputs" });
    }
  });

export class PlanTimeout extends Schema.TaggedError<PlanTimeout>()(
  "PlanTimeout",
  {}
) {}

// These readers intentionally erase SQL diagnostics. Give each a deadline
// before PostgreSQL's 15-second statement limit, without exposing its error.
const readerDeadline = Effect.timeoutOrElse({
  duration: "14 seconds",
  orElse: () => Effect.fail(new PlanTimeout()),
});

// Must run as one repeatable-read transaction. No pages or estimates
// from a previous read survive an error or a change of generation.
export const planningEvidence = (cutoff?: number, admittedMax?: number) =>
  Effect.gen(function* readPlanningEvidence() {
    const now = cutoff ?? (yield* Clock.currentTimeMillis);
    // Inventory can change while the page thread starts. Verify its tier
    // inside this same snapshot before loading or replaying any history.
    if (admittedMax !== undefined) {
      const current = yield* forecastLimitAt(now);
      if ((current ?? maxStageSize) !== admittedMax) {
        return yield* new WatchUnavailable({
          message: "Forecast limit changed",
        });
      }
    }
    const to = Math.floor(now / quarter) * quarter;
    const from = to - horizon;
    yield* checkSizes(from, to, now);
    const policy = yield* readPolicy;
    const roster = yield* planningEnrollment({ from, to: now + 1 }).pipe(
      readerDeadline
    );
    const counters = yield* operations({ from, to }).pipe(readerDeadline);

    // A provider has one plan per stage. Bound the structured clone
    // returning to the main thread even with a rotating provider list.
    const providers = new Set(policy.prices.map((row) => row.provider));
    if (providers.size > 128) {
      return yield* new PlanTooLarge({ limit: "providers" });
    }
    const history = yield* planningReadings(from, now);
    for (const reading of history) {
      for (const id of providersOf(reading)) {
        providers.add(id);
        if (providers.size > 128) {
          return yield* new PlanTooLarge({ limit: "providers" });
        }
      }
    }
    return { now, policy, roster, counters, history };
  });
