// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const Route = Schema.Struct({
  egress: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "A named egress route of iii's tailscale worker (home, say): the account's tabs and requests leave through its exit node, only while the route is up and has proved where it leaves, and are refused, naming the route, while it is not. The browser takes the route's proxy only when its operator listed it in allowed_proxies",
    })
  ),
  on_down: Schema.optionalKey(
    Schema.Literals(["fail", "direct"]).annotate({
      description:
        "What happens while the egress route is down or cannot prove where it leaves: fail (the default) refuses every tab and request, naming the route; direct sends them straight out from the engine instead",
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
          "Where traffic leaves, by site (linkedin) for all its accounts and signed-out calls, or by site/account (linkedin/personal) for one account, which wins over its site. A site not listed leaves from the engine",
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
