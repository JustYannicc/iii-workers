import { dailyEnrollment } from "access/contracts";
import { Clock, Effect, Schema } from "effect";
import { call, CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import { reportZone } from "./calendar.ts";
import type { Range } from "./calendar.ts";
import { UsageReport, UsageUnavailable, usageReport } from "./contracts.ts";
import { readDatabase, transport } from "./database.ts";
import { restricted } from "./ingest.ts";
import { usageAnswer, usageWindow } from "./period.ts";
import { readUsage } from "./usage-coverage.ts";
import type { UsageSnapshot } from "./usage-coverage.ts";

const unavailable = () => new UsageUnavailable({ reason: "unavailable" });
const valid = Schema.is(UsageReport);

const stored = (range: Range) =>
  Effect.gen(function* loadIntervals() {
    const url = yield* Effect.try({
      try: transport,
      catch: unavailable,
    });
    return yield* readUsage(range).pipe(
      Effect.provide(readDatabase(url)),
      restricted,
      Effect.mapError(unavailable)
    );
  });

type Source = (range: Range) => Effect.Effect<UsageSnapshot, UsageUnavailable>;

export const usageHandler = (load: Source) => {
  let warned = false;
  return implement(usageReport, ({ days }) =>
    Effect.gen(function* reportUsage() {
      // This is routing hygiene. The worker name does not authenticate anyone.
      if ((yield* CurrentInvocation)?.caller?.worker !== "gateway") {
        return yield* unavailable();
      }
      const log = yield* EvlogLogger;
      log.set({ ledger: { days } });
      const zone = reportZone();
      const window = usageWindow(yield* Clock.currentTimeMillis, days, zone);
      const { rows, lost, access } = yield* load({
        from: window.from,
        to: window.releasedTo,
      });
      log.set({ ledger: { days, restartCoverage: access === "ready" } });
      if (access === "claim" && !warned) {
        warned = true;
        yield* Effect.logWarning(
          "Restart coverage unavailable. Ledger cannot read the writer claim."
        );
      }
      const enrollment = yield* call(dailyEnrollment, {
        windows: window.ranges,
      }).pipe(Effect.mapError(unavailable));
      const answer = usageAnswer({
        days,
        zone,
        window,
        rows,
        lost,
        enrollment: enrollment.days,
        breakdown: process.env.LEDGER_BREAKDOWN === "enabled",
      });
      // Do not let invalid stored values reach the runtime's output encoder.
      if (!valid(answer)) {
        return yield* unavailable();
      }
      return answer;
    }).pipe(Effect.catchCause(() => Effect.fail(unavailable())))
  );
};

export const usageReportLive = usageHandler(stored);
