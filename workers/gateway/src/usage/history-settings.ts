import { Effect, Schema } from "effect";
import { SecretRef } from "iii-effect";

import { TimeZone, hostTimeZone } from "./time-zone.ts";

// Put help on the string before checking it so it survives in the nested JSON Schema.
export const httpAddress = (title: string, description: string) =>
  Schema.String.annotate({ title, description }).check(
    Schema.makeFilter(
      (value: string) => {
        try {
          const url = new URL(value);
          return (
            (url.protocol === "https:" || url.protocol === "http:") &&
            !url.username &&
            !url.password &&
            !url.hash &&
            !url.search
          );
        } catch {
          return false;
        }
      },
      { expected: "an HTTP(S) URL without credentials, a query or fragment" }
    )
  );

export const originOnly = Schema.makeFilter(
  (value: string) => URL.parse(value)?.pathname === "/",
  {
    expected: "an HTTP(S) origin",
  }
);
export const HttpOrigin = httpAddress(
  "Origin",
  "Use an address without a path."
).check(originOnly);

export const HistorySource = Schema.Struct({
  url: httpAddress(
    "History address",
    "Enter the address of the Manager Plus API that holds request history."
  ),
  adminKey: SecretRef.annotate({
    title: "History access key",
    description:
      "Choose the Manager Plus credential for reading usage history.",
  }).check(
    Schema.isPattern(/^secret:\/\//u, { expected: "a secret://NAME reference" })
  ),
});

export const historyDefaults = {
  historyMaxPageBytes: 16 * 1024 * 1024,
  historyMaxPagesPerSync: 100,
  historyMaxFileBytes: 1024 * 1024 * 1024,
  historyPagePauseMs: 250,
  historyRetentionDays: 400,
  historyStaleMinutes: 10,
  historyReconcileDays: 35,
  historyReconcileRequests: 40,
};

export const historySettings = {
  historyMaxPageBytes: Schema.Int.check(
    Schema.isBetween({ minimum: 1024 * 1024, maximum: 32 * 1024 * 1024 })
  )
    .annotate({
      title: "History page byte limit",
      description:
        "Maximum response bytes read from one Manager Plus history request before JSON parsing.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyMaxPageBytes)
      )
    ),
  historyMaxPagesPerSync: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 1000 })
  )
    .annotate({
      title: "History sync request limit",
      description:
        "Maximum Manager Plus history requests in one sync, including event pages, counts and previews. The next sync resumes the saved cursor.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyMaxPagesPerSync)
      )
    ),
  historyMaxFileBytes: Schema.Int.check(
    Schema.isBetween({
      minimum: 64 * 1024 * 1024,
      maximum: 16 * 1024 * 1024 * 1024,
    })
  )
    .annotate({
      title: "History database size limit",
      description:
        "Maximum size of the gateway's history database and SQLite sidecar files. When exceeded, the oldest rows are pruned.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyMaxFileBytes)
      )
    ),
  historyReconcileDays: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 400 })
  )
    .annotate({
      title: "Late usage lookback (days)",
      description:
        "Check this many completed days for late requests at most once a day or set zero to skip the check.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyReconcileDays)
      )
    ),
  historyReconcileRequests: Schema.Int.check(
    Schema.isBetween({ minimum: 2, maximum: 120 })
  )
    .annotate({
      title: "Request limit per history check",
      description:
        "The next check resumes from the saved day if it reaches this many requests.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyReconcileRequests)
      )
    ),
  timeZone: TimeZone.annotate({
    title: "Reporting time zone",
    description:
      "Choose the time zone that sets day boundaries for usage and forecasts, such as UTC.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(hostTimeZone))),
  historyPagePauseMs: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 60_000 })
  )
    .annotate({
      title: "Pause between history pages (milliseconds)",
      description:
        "A longer pause reduces how often the gateway requests another page from Manager Plus.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyPagePauseMs)
      )
    ),
  historyRetentionDays: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 3650 })
  )
    .annotate({
      title: "Usage history retention (days)",
      description: "The gateway removes older requests from its local history.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyRetentionDays)
      )
    ),
  historyStaleMinutes: Schema.Int.check(Schema.isGreaterThan(0))
    .annotate({
      title: "History refresh interval (minutes)",
      description:
        "After an import finishes, the gateway waits this long before fetching new usage.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyStaleMinutes)
      )
    ),
};
