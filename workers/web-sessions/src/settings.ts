// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const Route = Schema.Struct({
  egress: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      title: "Exit route",
      description:
        "Leave blank to connect directly from the server or name a verified Tailscale route whose proxy the browser must also allow for tabs.",
    })
  ),
  on_down: Schema.optionalKey(
    Schema.Literals(["fail", "direct"]).annotate({
      title: "When the route is unavailable",
      description:
        "If the route cannot be used or verified, fail blocks traffic by default and direct lets traffic leave from the server instead.",
    })
  ),
  runs_on: Schema.Literals(["engine", "device", "hosted"]).annotate({
    title: "Browser location",
    description:
      "Choose engine because device and hosted are unavailable and block every call using this route.",
  }),
});

export const settings = defineSettings({
  description:
    "Choose how accounts stay signed in and where browser traffic leaves the network.",
  sections: [
    {
      title: "Sign-in and sessions",
      fields: [
        "sign_in_minutes",
        "keep_alive_hours",
        "missed_check_hours",
        "missed_check_most_hours",
        "signed_out_tries",
        "signed_out_tries_hours",
      ],
    },
    { title: "Network routes", fields: ["routes"] },
    {
      title: "Request limits",
      fields: [
        "pace_ms",
        "most_wait_ms",
        "max_steps",
        "most_download_megabytes",
      ],
    },
  ],
  operator: [
    {
      env: "WEB_SESSIONS_MANAGERS",
      title: "Custom account managers",
      description:
        "The server chooses which workers may manage account sign-ins, with Connect as the default.",
    },
    {
      env: "WEB_SESSIONS_SITE_OWNERS",
      title: "Assigned site owners",
      description:
        "A site belongs to the worker with the same name unless the server assigns it to a different worker.",
    },
    {
      env: "WEB_SESSIONS_ALLOW_LOOPBACK",
      title: "Local test sites",
      description:
        "Only a server value of 1 allows connections to test sites on the same machine.",
    },
  ],
  schema: Schema.Struct({
    keep_alive_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 168, minimum: 1 })
    )
      .annotate({
        title: "Session check interval (hours)",
        description:
          "Check accounts whose last check is older than this and renew their sign-in if possible.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(12))),
    max_steps: Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 1 }))
      .annotate({
        title: "Steps per run",
        description:
          "Reject a run before it starts if it asks for more than this many steps.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    missed_check_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 24, minimum: 1 })
    )
      .annotate({
        title: "First pause after a missed check (hours)",
        description:
          "How long to wait before checking an account again when a check could not finish, with the pause doubling each time that happens in a row.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
    missed_check_most_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 168, minimum: 1 })
    )
      .annotate({
        title: "Longest pause after missed checks (hours)",
        description:
          "How long the pause between checks that cannot finish may grow, though never past the session check interval.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(6))),
    most_download_megabytes: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        title: "Maximum download size (MiB)",
        description:
          "Refuse files larger than this so each download fits in a single message.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    most_wait_ms: Schema.Int.check(
      Schema.isBetween({ maximum: 600_000, minimum: 0 })
    )
      .annotate({
        title: "Maximum wait for a turn (milliseconds)",
        description:
          "Reject the request if the required delay for this account exceeds this limit.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30_000))),
    pace_ms: Schema.Int.check(
      Schema.isBetween({ maximum: 60_000, minimum: 1000 })
    )
      .annotate({
        title: "Minimum gap between requests (milliseconds)",
        description:
          "Space page loads and data requests apart for each account, allowing longer gaps when a site requires them.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2000))),
    routes: Schema.Record(Schema.String, Route)
      .annotate({
        title: "Site and account routes",
        description:
          "Use a site name for all its accounts or site/account to override it for one account, with unlisted sites connecting directly from the server.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    sign_in_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 120, minimum: 1 })
    )
      .annotate({
        title: "Sign-in time limit (minutes)",
        description:
          "How long the browser tab waits for the person to finish signing in.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
    signed_out_tries: Schema.Int.check(
      Schema.isBetween({ maximum: 6, minimum: 0 })
    )
      .annotate({
        title: "Tries after a sign-out",
        description:
          "How many times to look again by itself when a site known to report sign-outs wrongly says an account is signed out, with 0 leaving it to you at once.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(4))),
    signed_out_tries_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 168, minimum: 1 })
    )
      .annotate({
        title: "Time for tries after a sign-out (hours)",
        description:
          "How long after the sign-out the last of those tries is made, with the pauses between them growing and never under about an hour.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
  }),
});
export type Settings = typeof settings.schema.Type;
