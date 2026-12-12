// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const Route = Schema.Struct({
  egress: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "A named egress route of the tailscale worker (an exit node the site must see the account come from). Not available yet: the stock browser has no proxy per tab, so such an account fails closed",
    })
  ),
  runs_on: Schema.Literals(["engine", "device", "hosted"]).annotate({
    description:
      "Where the browser runs: engine (the browser worker on the engine's machine, the only one available today), device (a browser on the person's own device) or hosted (a hosted browser service)",
  }),
});

export const settings = defineSettings({
  description: "How web-sessions paces, waits and keeps sessions alive.",
  schema: Schema.Struct({
    keep_alive_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 168, minimum: 1 })
    )
      .annotate({
        description:
          "How often every connected account is opened to check it is still signed in and to save its renewed session",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(12))),
    max_steps: Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 1 }))
      .annotate({ description: "The most steps one run may take" })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    most_download_megabytes: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        description:
          "The largest file web-sessions::download hands on; every answer travels through the engine as one message",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    most_wait_ms: Schema.Int.check(
      Schema.isBetween({ maximum: 600_000, minimum: 0 })
    )
      .annotate({
        description:
          "How long a call waits for its turn at a person's pace before failing with TooFast",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30_000))),
    pace_ms: Schema.Int.check(
      Schema.isBetween({ maximum: 60_000, minimum: 1000 })
    )
      .annotate({
        description:
          "The least time between two page loads or JSON calls for one account, on any site. A site may ask for more, never less; below one second is never taken, whatever is set",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2000))),
    routes: Schema.Record(Schema.String, Route)
      .annotate({
        description:
          "Where each account's browser runs, by site/account (migros/personal). An account not listed runs on the engine",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    sign_in_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 120, minimum: 1 })
    )
      .annotate({
        description:
          "How long a person has to finish signing in in the browser tab",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
  }),
});
export type Settings = typeof settings.schema.Type;
