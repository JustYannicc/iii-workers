// What a person can change in iii while the worker runs: what a call gets when it does not say, and
// which accounts report changes, how often. And which GitLabs they checked for variables the worker
// cannot see.
import { Effect, Option, Schema } from "effect";
import { defineSettings } from "iii-effect";

const isBroken = (what: string, so = "its default counts") =>
  Effect.logWarning(`${what} cannot be read, so ${so}`);

/**
 * No account's name, which holds no blank: it stands in the list of accounts to watch when that cannot
 * be read, since an empty one means all of them, and somebody may have named a few.
 */
export const NONE = ["no account"];
const NONE_WATCHED = "no account is watched for these events";

/**
 * A field that falls back to its default when it is left out and when its value is broken. A worker
 * otherwise keeps every last good value as soon as one is broken, and a GitLab taken out of the list
 * below would go on counting as checked. The log then names the setting, never its value.
 */
const withDefault = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  name: string,
  schema: S,
  value: S["Encoded"] & S["Type"],
  /** What counts instead of the default when it is broken, and how the log says that. */
  broken?: { readonly so: string; readonly value: S["Encoded"] & S["Type"] }
) =>
  schema.pipe(
    Schema.catchDecoding(() =>
      isBroken(`The setting ${name}`, broken?.so).pipe(
        Effect.as(Option.some(broken?.value ?? value))
      )
    ),
    Schema.withDecodingDefaultKey(Effect.succeed(value))
  );

const Fields = Schema.Struct({
  pollSeconds: withDefault(
    "pollSeconds",
    Schema.Int.check(Schema.isBetween({ maximum: 3600, minimum: 30 })).annotate(
      {
        description:
          "How often to check GitLab for changed merge requests, changed issues and finished pipelines while something is listening for them.",
        title: "Check interval (seconds)",
      }
    ),
    60
  ),
  eventAccounts: withDefault(
    "eventAccounts",
    Schema.Array(Schema.String.check(Schema.isMinLength(1))).annotate({
      description:
        "The accounts whose merge requests, issues and pipelines are checked for changes, or empty for every connected GitLab account.",
      title: "Accounts to watch",
    }),
    [],
    { so: NONE_WATCHED, value: NONE }
  ),
  dueLimit: withDefault(
    "dueLimit",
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
    "eventAttempts",
    Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
      description:
        "Stop retrying a change after this many attempts with an uncertain result.",
      title: "Delivery attempts",
    }),
    5
  ),
  logLines: withDefault(
    "logLines",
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
    "perPage",
    Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
      description: "How many items a list returns when a call does not say.",
      title: "Results per page",
    }),
    20
  ),
  gitlabsWithoutInstanceVariables: withDefault(
    "gitlabsWithoutInstanceVariables",
    Schema.Array(Schema.String).annotate({
      description:
        "A function may start a pipeline without asking at each GitLab whose address is listed here, such as gitlab.example.com, so list one only when its administrator found no CI/CD variables for the whole instance, and take it out as soon as it gets any.",
      title: "GitLabs without instance-wide CI/CD variables",
    }),
    []
  ),
});

export const settings = defineSettings({
  description:
    "How many items a list returns and how much of a job's log is shown when a call does not say, which accounts report changes, how often, and at which GitLabs a function may start a pipeline without asking.",
  // The same for a value that holds no settings at all.
  schema: Fields.pipe(
    Schema.catchDecoding(() =>
      isBroken("Every setting", `the defaults count, and ${NONE_WATCHED}`).pipe(
        Effect.as(Schema.decodeUnknownOption(Fields)({ eventAccounts: NONE }))
      )
    )
  ),
});
