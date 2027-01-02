// What a person can change in iii while the worker runs: what a call gets when it does not say, and
// which accounts report changes, how often, and how often a watch looks.
import { Effect, Option, Schema } from "effect";
import { defineSettings } from "iii-effect";
import { CLICKS_CHANGE } from "item-pages/click";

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
 * otherwise keeps every last good value as soon as one is broken. The log then names the setting, never its value.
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
  console_changes: withDefault(
    "console_changes",
    Schema.Literals(CLICKS_CHANGE).annotate({
      description:
        "Choose what your own click on the pull requests and issues pages of the iii console changes on GitLab right away, without asking you for an approval first: nothing (off), only comments, labels, assignees and reviewers (small), or everything, merging and closing too (all).",
      title: "Changes from the console",
    }),
    "off"
  ),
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
  watchSeconds: withDefault(
    "watchSeconds",
    Schema.Int.check(Schema.isBetween({ maximum: 3600, minimum: 30 })).annotate(
      {
        description:
          "How often to check GitLab for changes to a merge request, issue or pipeline a chat watches.",
        title: "Check interval of a watch (seconds)",
      }
    ),
    60
  ),
});

export const settings = defineSettings({
  description:
    "How many items a list returns and how much of a job's log is shown when a call does not say, which accounts report changes and how often, how often a watched item is checked, and whether a click in the console changes things.",
  // The same for a value that holds no settings at all.
  schema: Fields.pipe(
    Schema.catchDecoding(() =>
      isBroken("Every setting", `the defaults count, and ${NONE_WATCHED}`).pipe(
        Effect.as(Schema.decodeUnknownOption(Fields)({ eventAccounts: NONE }))
      )
    )
  ),
});
