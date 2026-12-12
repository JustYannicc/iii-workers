import { Effect, Schema } from "effect";
import { SecretRef } from "iii-effect";

import { TimeZone, hostTimeZone } from "./time-zone.ts";

export const HttpUrl = Schema.String.check(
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

export const HttpOrigin = HttpUrl.check(
  Schema.makeFilter((value: string) => URL.parse(value)?.pathname === "/", {
    expected: "an HTTP(S) origin",
  })
);

export const HistorySource = Schema.Struct({
  url: HttpUrl.annotate({
    description: "Base address of the CPA Manager Plus panel API.",
  }),
  adminKey: SecretRef.check(
    Schema.isPattern(/^secret:\/\//u, { expected: "a secret://NAME reference" })
  ).annotate({ description: "The CPA Manager Plus admin key, by reference." }),
});

export const historyDefaults = {
  historyPagePauseMs: 250,
  historyRetentionDays: 400,
  historyStaleMinutes: 10,
  historyReconcileDays: 35,
  historyReconcileRequests: 40,
};

export const historySettings = {
  historyReconcileDays: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 400 })
  )
    .annotate({
      description:
        "Complete calendar days checked for backdated usage during a history sync, at most once a day. Zero disables the check.",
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
      description:
        "Maximum Manager Plus requests made by one reconciliation run. The next run resumes its saved day.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyReconcileRequests)
      )
    ),
  timeZone: TimeZone.annotate({
    description:
      "IANA time zone for usage days, forecasts and the Models page. Defaults to the host's time zone.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(hostTimeZone))),
  historyPagePauseMs: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 60_000 })
  )
    .annotate({
      description: "Milliseconds to pause between Manager Plus history pages.",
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
      description: "Days of request history to retain in the gateway's file.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyRetentionDays)
      )
    ),
  historyStaleMinutes: Schema.Int.check(Schema.isGreaterThan(0))
    .annotate({
      description:
        "Minutes after a history sync completes before the gateway starts another.",
    })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(historyDefaults.historyStaleMinutes)
      )
    ),
};
