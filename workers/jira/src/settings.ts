// What a person tunes while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the Jira functions pick a site and how much they read, which accounts report changed issues, how often, how often a watched issue is checked, and whether a click in the console changes things.",
  schema: Schema.Struct({
    console_changes: Schema.Boolean.annotate({
      title: "Changes from the console",
      description:
        "Let your own click on the issues page of the iii console change things in Jira right away, without asking you for an approval first.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    poll_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 30 })
    )
      .annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check Jira for changed issues while something is listening for them.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    event_accounts: Schema.Array(Schema.String.check(Schema.isMinLength(1)))
      .annotate({
        title: "Accounts to watch",
        description:
          "The accounts whose issues are checked for changes, or empty for every connected Jira account.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    due_limit: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    )
      .annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    event_attempts: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 1 })
    )
      .annotate({
        title: "Delivery attempts",
        description:
          "Stop retrying a change after this many attempts with an uncertain result.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    default_site: Schema.String.annotate({
      title: "Default site",
      description:
        "The site to use when a call does not name one, or empty to refuse such calls when the account reaches several.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    page_size: Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }))
      .annotate({
        title: "Results per page",
        description:
          "How many issues, comments, work logs, projects or people a list returns when a call does not say.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
    watch_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 30 })
    )
      .annotate({
        title: "Check interval of a watch (seconds)",
        description:
          "How often to check Jira for changes to an issue a chat watches.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
  }),
});
