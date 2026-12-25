// What a person can change in iii while the worker runs: what a call gets when it does not say, and
// which accounts report changes, how often.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How many items a list returns and how much of a job's log is shown when a call does not say, and which accounts report changes, how often.",
  schema: Schema.Struct({
    pollSeconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 30 })
      ).annotate({
        description:
          "How often to check GitLab for changed merge requests, changed issues and finished pipelines while something is listening for them.",
        title: "Check interval (seconds)",
      }),
      60
    ),
    eventAccounts: withDefault(
      Schema.Array(Schema.String.check(Schema.isMinLength(1))).annotate({
        description:
          "The accounts whose merge requests, issues and pipelines are checked for changes, or empty for every connected GitLab account.",
        title: "Accounts to watch",
      }),
      []
    ),
    dueLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        description:
          "Hold back new changes while this many are waiting for delivery.",
        title: "Waiting changes",
      }),
      1000
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "Stop retrying a change after this many attempts with an uncertain result.",
          title: "Delivery attempts",
        }
      ),
      5
    ),
    logLines: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        description:
          "How many of the last lines of a job's log are returned when a call does not say.",
        title: "Job log length (lines)",
      }),
      200
    ),
    perPage: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "How many items a list returns when a call does not say.",
          title: "Results per page",
        }
      ),
      20
    ),
  }),
});
