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
  READ_AS_WORDS,
  site,
  startAt,
} from "./shared.ts";

export const Worklog = Schema.Struct({
  author: Schema.NullOr(Person),
  comment: Schema.NullOr(
    Schema.String.annotate({
      description: `The comment as plain text; formatting is not kept. ${READ_AS_WORDS}`,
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
  title: "List work logged on an issue",
  description: `Lists the work logged on a Jira issue, oldest first: who, when, how long and the comment as text, where ${READ_AS_WORDS}`,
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
