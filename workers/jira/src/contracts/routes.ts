/* oxlint-disable max-classes-per-file -- the one failure the refusing functions add. */
// What a person can do in Jira Cloud that this worker cannot do through Atlassian's OAuth API
// yet. Each has its function already, under the name it keeps once a route is built, so the gap
// is visible: today it fails with NotOffered, naming why and the route planned for it (an API
// token account through connect, or iii's browser worker on Jira's page).
// When a route is built, the contract stays and only its handler changes.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";

import {
  account,
  Failure,
  IssueKey,
  limit,
  NumericId,
  site,
} from "./shared.ts";

/** Atlassian's OAuth API does not offer this; the route planned for it is named. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability}: ${this.reason} Planned route: ${this.route}`;
  }
}

const Done = Schema.Struct({ done: Schema.Boolean });
const BoardId = Schema.Int.check(Schema.isGreaterThan(0)).annotate({
  description: "The board's id (jira::agile::get-all-boards).",
});
const RuleId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9-]{1,64}$/u)
).annotate({ description: "The automation rule's id." });

/** What every refusing function shares: its failures, and a description that says it refuses. */
const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NotOffered, which names the planned route.`,
  error: Schema.Union([Failure, NotOffered]),
});

/** What a refusing write shares beside that: what it would be once its route is built. */
const refusingWrite = (description: string, refuses: string) => ({
  ...refusing(description),
  // The one line of everything that always refuses: nobody has anything to approve there.
  approvalDescribe: "jira::refused::describe",
  error: Schema.Union([Failure, NotOffered, NeedsPersonApproval]),
  onBehalf: "sends" as const,
  refuses,
});

export const exportIssues = defineFunction({
  title: "Export issues (not offered)",
  ...refusing(
    "Exports the issues a JQL query finds as a file, as Jira's issue search does (Export > CSV, Word, XML or a printable page). jira::issues::search reads the same issues as data now."
  ),
  id: "jira::issues::export",
  input: Schema.Struct({
    account,
    fields: Schema.optionalKey(
      Schema.Literals(["all", "current"]).annotate({
        description: "Every field, or the search's current columns.",
      })
    ),
    format: Schema.Literals(["csv", "word", "xml", "html"]),
    jql: Schema.String.check(Schema.isMinLength(1)),
    site,
  }),
  output: Schema.Struct({
    base64: Schema.String,
    content_type: Schema.String,
    name: Schema.String,
  }),
  readOnly: true,
});

export const redactIssue = defineFunction({
  title: "Redact an issue (not offered)",
  ...refusingWrite(
    "Redacts a passage from an issue's summary, description or a comment, as Jira's Redact does: the text is replaced by a marker for everyone, for good. Needs the Redact permission and a Premium or Enterprise site.",
    "Atlassian offers redaction to an API token only"
  ),
  id: "jira::issues::redact",
  input: Schema.Struct({
    account,
    comment_id: Schema.optionalKey(
      NumericId.annotate({
        description: "The comment holding the passage, when it is in one.",
      })
    ),
    field: Schema.Literals(["summary", "description", "comment"]),
    key: IssueKey,
    passage: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The exact text to redact.",
    }),
    reason: Schema.optionalKey(Schema.String),
    site,
  }),
  output: Schema.Struct({ job_id: Schema.String }),
});

export const getReport = defineFunction({
  title: "Read a report (not offered)",
  ...refusing(
    "Reads a Jira Software report of a board: a sprint report, burndown or burnup, velocity, cumulative flow, control chart, epic or version report. jira::agile::get-reports-for-board lists which a board has."
  ),
  id: "jira::reports::get",
  input: Schema.Struct({
    account,
    board: BoardId,
    report: Schema.Literals([
      "sprint",
      "burndown",
      "burnup",
      "velocity",
      "cumulative-flow",
      "control-chart",
      "epic",
      "version",
    ]),
    site,
    sprint: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThan(0)).annotate({
        description:
          "The sprint, for a sprint report, burndown or burnup; the latest without it.",
      })
    ),
  }),
  output: Schema.Struct({
    data: Schema.Json.annotate({ description: "The report's figures." }),
    url: Schema.String.annotate({ description: "Where a person opens it." }),
  }),
  readOnly: true,
});

export const setBoardColumns = defineFunction({
  title: "Change a board's columns (not offered)",
  ...refusingWrite(
    "Sets a board's columns, the statuses in each and their limits (Board settings > Columns). jira::agile::get-configuration reads them now.",
    "Jira's API reads a board's columns but does not change them"
  ),
  id: "jira::boards::set-columns",
  input: Schema.Struct({
    account,
    board: BoardId,
    columns: Schema.Array(
      Schema.Struct({
        max: Schema.optionalKey(Schema.Int),
        min: Schema.optionalKey(Schema.Int),
        name: Schema.String.check(Schema.isMinLength(1)),
        statuses: Schema.Array(Schema.String).annotate({
          description: "The statuses in the column, by name or id.",
        }),
      })
    ),
    site,
  }),
  output: Done,
});

export const subscribeFilter = defineFunction({
  title: "Subscribe to a filter (not offered)",
  ...refusingWrite(
    "Subscribes the person, or a group, to a saved filter: Jira emails its issues on a schedule (Filters > Subscribe).",
    "Jira's API cannot add a subscription"
  ),
  id: "jira::filters::subscribe",
  input: Schema.Struct({
    account,
    filter: NumericId.annotate({ description: "The filter's id." }),
    group: Schema.optionalKey(
      Schema.String.annotate({
        description: "A group to send it to instead of the person.",
      })
    ),
    only_when_issues: Schema.optionalKey(Schema.Boolean),
    schedule: Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "When, in words Jira's schedule offers: daily at 09:00, every Monday at 08:00, the 1st of each month.",
    }),
    site,
  }),
  output: Schema.Struct({ subscription_id: Schema.String }),
});

export const listNotifications = defineFunction({
  title: "List notifications (not offered)",
  ...refusing(
    "Lists the person's Jira notifications, the bell in Jira's top bar: who did what on which issue, and whether it was read."
  ),
  id: "jira::notifications::list",
  input: Schema.Struct({
    account,
    limit,
    site,
    unread_only: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    notifications: Schema.Array(
      Schema.Struct({
        at: Schema.String,
        issue: Schema.NullOr(Schema.String),
        read: Schema.Boolean,
        text: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const setLanguage = defineFunction({
  title: "Change your language (not offered)",
  ...refusing(
    "Sets the language Jira shows the person (Personal settings > Language), such as de_DE."
  ),
  onBehalf: "nobody_else",
  refuses:
    "Atlassian took away the address that set it; the person sets it in their Atlassian account",
  id: "jira::preferences::set-language",
  input: Schema.Struct({
    account,
    locale: Schema.String.check(
      Schema.isPattern(/^[a-z]{2,3}(?:_[A-Z]{2})?$/u)
    ).annotate({ description: "A locale, such as en_US or de_DE." }),
    site,
  }),
  output: Schema.Struct({ locale: Schema.String }),
});

const Rule = Schema.Struct({
  enabled: Schema.Boolean,
  id: RuleId,
  name: Schema.String,
  trigger: Schema.String.annotate({
    description: "What starts it, such as an issue created, or manual.",
  }),
});

export const listRules = defineFunction({
  title: "List automations (not offered)",
  ...refusing(
    "Lists the automation rules the person can see (Project settings > Automation, or Settings > System > Automation), each with its trigger and whether it is on."
  ),
  id: "jira::automation::rules::list",
  input: Schema.Struct({
    account,
    manual_only: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Only the rules a person runs by hand on an issue.",
      })
    ),
    site,
  }),
  output: Schema.Struct({ rules: Schema.Array(Rule) }),
  readOnly: true,
});

export const runRule = defineFunction({
  title: "Run an automation (not offered)",
  ...refusingWrite(
    "Runs a manually triggered automation rule on issues, as the issue view's Automation menu does.",
    "Atlassian's Automation API refuses app sign-ins"
  ),
  id: "jira::automation::rules::run",
  input: Schema.Struct({
    account,
    issues: Schema.Array(IssueKey).check(Schema.isMinLength(1)),
    rule: RuleId,
    site,
  }),
  output: Schema.Struct({
    results: Schema.Array(
      Schema.Struct({ issue: Schema.String, status: Schema.String })
    ),
  }),
});

export const setRuleEnabled = defineFunction({
  title: "Switch an automation (not offered)",
  ...refusingWrite(
    "Turns an automation rule on or off.",
    "Atlassian's Automation API refuses app sign-ins"
  ),
  id: "jira::automation::rules::set-enabled",
  input: Schema.Struct({
    account,
    enabled: Schema.Boolean,
    rule: RuleId,
    site,
  }),
  output: Schema.Struct({ enabled: Schema.Boolean, rule: Schema.String }),
});
