import { Clock, Effect } from "effect";
import { callerIs, EvlogLogger, implement } from "iii-effect";
import { privateSql } from "iii-effect-adapters/private-sql";

import { weekReport } from "./claude-weeks-view.ts";
import { readings } from "./collector.ts";
import { claudeWeeks, ClaudeWeeksFailure } from "./contracts.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading } from "./readings.ts";

export const latestClaudeReading = Effect.gen(function* latestScheduled() {
  const now = yield* Clock.currentTimeMillis;
  const recent = yield* readings(now - DEFAULT_MAX_SAMPLE_GAP_MS + 1, now);
  return recent.findLast((row) => row.regular === true);
}).pipe(privateSql);

const unavailable = () => new ClaudeWeeksFailure({ reason: "unavailable" });

export const claudeWeeksLive = <R = never>(
  read?: Effect.Effect<Reading | undefined, unknown, R>
) =>
  implement(claudeWeeks, () =>
    Effect.gen(function* readWeeklyLimits() {
      if (!(yield* callerIs((worker) => worker === "gateway"))) {
        return yield* new ClaudeWeeksFailure({ reason: "refused" });
      }
      if (!read) {
        return yield* unavailable();
      }
      const row = yield* read.pipe(
        Effect.timeout("5 seconds"),
        Effect.mapError(unavailable)
      );
      const report = weekReport(row, yield* Clock.currentTimeMillis);
      if (!report) {
        return yield* unavailable();
      }
      (yield* EvlogLogger).set({ weeklyLimits: "ok" });
      return report;
    }).pipe(Effect.catchDefect(() => Effect.fail(unavailable())))
  );
