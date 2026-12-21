import { Effect } from "effect";
import { callerIs, EvlogLogger, implement } from "iii-effect";

import { status, StatusRefused } from "./contracts.ts";
import type { WatchUnavailable } from "./failure.ts";
import { pageStatus } from "./page-status.ts";
import type { PageReading } from "./page-status.ts";
import { StatusUnavailable } from "./status-unavailable.ts";

const unavailable = () =>
  new StatusUnavailable({ message: "Provider status unavailable" });

const record = (page: "ok" | "refused" | "unavailable") =>
  Effect.gen(function* logOutcome() {
    const log = yield* EvlogLogger;
    log.set({ page });
  });

export const statusLive = <R = never>(
  read: Effect.Effect<PageReading, WatchUnavailable, R> | undefined
) =>
  implement(status, () =>
    Effect.gen(function* readForPage() {
      const allowed = yield* callerIs((worker) => worker === "gateway");
      if (!allowed) {
        return yield* new StatusRefused({
          message: "watch::status answers the gateway only",
        });
      }
      if (read === undefined) {
        return yield* unavailable();
      }
      return pageStatus(yield* read.pipe(Effect.mapError(unavailable)));
    }).pipe(
      // Translate before iii-effect records the failure in the wide event.
      Effect.catchDefect(() => Effect.fail(unavailable())),
      Effect.tap(() => record("ok")),
      Effect.tapError((failure) =>
        record(failure._tag === "StatusRefused" ? "refused" : "unavailable")
      )
    )
  );

export const offlineStatus = statusLive(undefined);
