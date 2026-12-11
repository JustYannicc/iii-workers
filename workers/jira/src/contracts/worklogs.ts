/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Work logged on an issue, with its comment as plain text both ways. Everything else about
// worklogs (moving, deleting in bulk, properties, what changed since) is a generated function.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  IssueKey,
  limit,
  NextStart,
  Person,
  site,
  startAt,
  text,
} from "./shared.ts";

export const Worklog = Schema.Struct({
  author: Schema.NullOr(Person),
  comment: Schema.NullOr(
    Schema.String.annotate({
      description: "The comment as plain text; formatting is not kept.",
    })
  ),
  id: Schema.String,
  started: Schema.String.annotate({ description: "When the work began." }),
  time_spent: Schema.String.annotate({
    description: "As Jira shows it, such as 1h 30m.",
  }),
  time_spent_seconds: Schema.Int,
});
export type Worklog = typeof Worklog.Type;

export const listWorklogs = defineFunction({
  description:
    "Lists the work logged on a Jira issue, oldest first: who, when, how long and the comment as text.",
  error: Failure,
  id: "jira::worklogs::list",
  input: Schema.Struct({
    account,
    key: IssueKey,
    limit,
    site,
    start_at: startAt,
  }),
  output: Schema.Struct({
    next_start_at: NextStart,
    worklogs: Schema.Array(Worklog),
  }),
  readOnly: true,
});

export const addWorklog = defineFunction({
  description:
    "Logs time on a Jira issue in the person's name, such as 1h 30m, optionally with a comment. The remaining estimate goes down by the time logged unless adjust_estimate says leave.",
  error: Failure,
  id: "jira::worklogs::add",
  input: Schema.Struct({
    account,
    adjust_estimate: Schema.optionalKey(
      Schema.Literals(["auto", "leave"]).annotate({
        description:
          "auto (the default) lowers the remaining estimate by the time logged; leave keeps it.",
      })
    ),
    comment: Schema.optionalKey(text("What the time went on, as plain text.")),
    key: IssueKey,
    site,
    started: Schema.optionalKey(
      Schema.String.check(
        Schema.isPattern(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u
        ),
        Schema.makeFilter(
          (value: string) =>
            !Number.isNaN(Date.parse(value)) || "not a date and time"
        )
      ).annotate({
        description:
          "When the work began, with its offset: 2026-12-08T09:00:00+01:00. Now unless given.",
      })
    ),
    time_spent: Schema.String.check(
      Schema.isPattern(/^\s*(?:\d+(?:\.\d+)?\s*[wdhm]\s*)+$/u)
    ).annotate({
      description:
        "How long, as Jira writes it: 1w 2d 3h 30m (weeks and days as the site counts them).",
    }),
  }),
  output: Worklog,
});
