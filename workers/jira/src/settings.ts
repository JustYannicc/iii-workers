// What a person tunes while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";
import { CLICKS_CHANGE } from "item-pages/click";

export const settings = defineSettings({
  description:
    "How the Jira functions pick a site and how much they read, which accounts report changed issues, how often, how often a watched issue is checked, and whether a click in the console changes things.",
  schema: Schema.Struct({
    console_changes: Schema.Literals(CLICKS_CHANGE)
      .annotate({
        title: "Changes from the console",
        description:
          "Choose what your own click on the issues page of the iii console changes in Jira right away, without asking you for an approval first: nothing (off), only comments, labels and who has it (small), or everything, moving an issue too (all).",
      })
      .pipe(
        // Anything else counts as off: a value nobody can read turns nothing on, and holds up no other setting.
        Schema.catchDecoding(() => Effect.succeedSome("off" as const)),
        Schema.withDecodingDefaultKey(Effect.succeed("off" as const))
      ),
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
