// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Grafana; without it the default account is used. Functions
// that change nothing say readOnly; the four writes do not.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { grafana } from "./service.ts";
import { between } from "./settings.ts";
import {
  Alert,
  AlertRule,
  AlertRuleState,
  Annotation,
  Dashboard,
  DashboardHit,
  Datasource,
  Labels,
  Matcher,
  QueryModel,
  QueryResult,
} from "./shapes.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";
export {
  createInvite,
  createToken,
  keepContactPointSecrets,
  listContactPoints,
  listInvites,
  revokeInvite,
} from "./keep.ts";
export {
  apiGet,
  apiSend,
  askAssistant,
  installPlugin,
  listChecks,
  listLoadTests,
  listServerUsers,
  listStacks,
  NeedsAnotherRoute,
  renderDashboard,
  whoIsOnCall,
} from "./reach.ts";

/** What any Grafana function can fail with. The first two say what a person has to do. */
export const { Failure } = grafana;
const { account } = grafana;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));
const limit = (most: number, usual: number) =>
  optional(between(1, most), `Most to return, ${usual} unless given.`);
const epoch = (description: string) =>
  optional(Schema.Int, `${description}, in epoch milliseconds.`);

/** A silence longer than the worker's longestSilenceHours setting allows. Nothing was sent. */
export class SilenceTooLong extends Schema.TaggedError<SilenceTooLong>()(
  "SilenceTooLong",
  { hours: Schema.Int, minutes: Schema.Int }
) {
  override get message() {
    return `A silence may last at most ${this.hours} hours here (the longestSilenceHours setting); ${this.minutes} minutes were asked.`;
  }
}

export const searchDashboards = defineFunction({
  description:
    "Finds dashboards in a Grafana by words in their title, a tag, a folder, or starred.",
  error: Failure,
  id: "grafana::dashboards::search",
  input: Schema.Struct({
    account,
    folderUid: optional(Id, "Only dashboards in this folder."),
    limit: limit(5000, 50),
    query: optional(Schema.String, "Words in the title."),
    starred: optional(Schema.Boolean, "Only starred dashboards."),
    tag: optional(Schema.String, "Only dashboards with this tag."),
  }),
  output: Schema.Struct({ dashboards: Schema.Array(DashboardHit) }),
  readOnly: true,
});

export const getDashboard = defineFunction({
  description:
    "Reads one dashboard: its panels with the queries behind each, its variables and its time range.",
  error: Failure,
  id: "grafana::dashboards::get",
  input: Schema.Struct({
    account,
    panel: optional(Schema.Int, "Only the panel with this id."),
    uid: Id.annotate({ description: "The dashboard's uid, from search." }),
  }),
  output: Dashboard,
  readOnly: true,
});

export const listDatasources = defineFunction({
  description:
    "Lists a Grafana's data sources, such as Prometheus and Loki, with the uid a query needs.",
  error: Failure,
  id: "grafana::datasources::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ datasources: Schema.Array(Datasource) }),
  readOnly: true,
});

// What every query takes besides the query itself.
export const QueryRange = Schema.Struct({
  account,
  datasource: Id.annotate({
    description: "The data source's uid, from grafana::datasources::list.",
  }),
  frames: limit(10_000, 50),
  from: optional(
    Schema.String,
    "Where the range starts: now-1h, or epoch milliseconds. now-1h unless given."
  ),
  maxDataPoints: optional(
    between(1, 11_000),
    "Most points per series Grafana computes; Grafana widens the step to fit. As many as rows unless given."
  ),
  rows: optional(
    between(1, 100_000),
    "Most rows of each frame to return; the worker's queryRows setting unless given."
  ),
  to: optional(Schema.String, "Where the range ends: now unless given."),
});

export const queryDatasource = defineFunction({
  description:
    "Runs one PromQL or LogQL query against a Prometheus or Loki data source, as a panel would, and returns its frames as columns. Only `expr` is sent, so it cannot change anything.",
  error: Failure,
  id: "grafana::datasources::query",
  input: Schema.Struct({
    ...QueryRange.fields,
    expr: Schema.NonEmptyString.annotate({
      description:
        'The query, such as sum(rate(http_requests_total[5m])) or {app="api"} |= "error". A panel query\'s expr from grafana::dashboards::get works as it is.',
    }),
    instant: optional(
      Schema.Boolean,
      "One value per series at `to` instead of a range."
    ),
  }),
  output: QueryResult,
  readOnly: true,
});

export const runQuery = defineFunction({
  description:
    "Runs one query exactly as given, for data sources queried with something other than expr: SQL, InfluxQL, Graphite, or a panel query's model from grafana::dashboards::get. Some data sources can change data this way (SQL with a database user that may write), so it is a write.",
  error: Failure,
  id: "grafana::datasources::run",
  input: Schema.Struct({
    ...QueryRange.fields,
    model: QueryModel.annotate({
      description:
        'The query as the data source takes it, such as {"rawSql":"select …","format":"table"}.',
    }),
  }),
  output: QueryResult,
});

export const listAlertRules = defineFunction({
  description:
    "Lists a Grafana's alert rules with their state now (firing, pending or inactive) and their health.",
  error: Failure,
  id: "grafana::alert-rules::list",
  input: Schema.Struct({
    account,
    state: optional(
      Schema.Literals(["firing", "pending", "inactive", "recovering"]),
      "Only rules in this state."
    ),
  }),
  output: Schema.Struct({ rules: Schema.Array(AlertRuleState) }),
  readOnly: true,
});

export const getAlertRule = defineFunction({
  description:
    "Reads one alert rule: its queries, condition, labels and how long it waits before firing.",
  error: Failure,
  id: "grafana::alert-rules::get",
  input: Schema.Struct({
    account,
    uid: Id.annotate({ description: "The rule's uid." }),
  }),
  output: AlertRule,
  readOnly: true,
});

export const listAlerts = defineFunction({
  description:
    "Lists the alerts firing in a Grafana now, with whether a silence covers each.",
  error: Failure,
  id: "grafana::alerts::list",
  input: Schema.Struct({
    account,
    labels: optional(
      Labels,
      'Only alerts with all these labels, such as {"alertname":"High latency"}.'
    ),
    silenced: optional(
      Schema.Boolean,
      "Include silenced alerts. true unless given."
    ),
  }),
  output: Schema.Struct({ alerts: Schema.Array(Alert) }),
  readOnly: true,
});

export const listAnnotations = defineFunction({
  description:
    "Lists annotations: the notes and marks on a Grafana's graphs, such as deploys and incidents, newest first.",
  error: Failure,
  id: "grafana::annotations::list",
  input: Schema.Struct({
    account,
    dashboardUid: optional(Id, "Only this dashboard's."),
    from: epoch("Only from this time on"),
    limit: limit(5000, 100),
    panelId: optional(Schema.Int, "Only this panel's, with dashboardUid."),
    tag: optional(Schema.String, "Only those with this tag."),
    to: epoch("Only up to this time"),
  }),
  output: Schema.Struct({ annotations: Schema.Array(Annotation) }),
  readOnly: true,
});

export const createAnnotation = defineFunction({
  description:
    "Writes an annotation: a note on a Grafana's graphs at a time or over a range, such as a deploy. Without a dashboard it shows wherever its tags are asked for.",
  error: Failure,
  id: "grafana::annotations::create",
  input: Schema.Struct({
    account,
    dashboardUid: optional(Id, "The dashboard it belongs to."),
    panelId: optional(
      Schema.Int,
      "The panel it belongs to, with dashboardUid."
    ),
    tags: optional(Schema.Array(Schema.String), "Tags, such as deploy."),
    text: Schema.NonEmptyString.annotate({ description: "What happened." }),
    time: epoch("When; now unless given"),
    timeEnd: epoch("The end, for a range rather than a moment"),
  }),
  output: Schema.Struct({ id: Schema.Int }),
});

export const createSilence = defineFunction({
  description:
    "Silences alerts: those whose labels match every matcher send no notifications until the silence ends. Starts now.",
  error: Schema.Union([Failure, SilenceTooLong]),
  id: "grafana::silences::create",
  input: Schema.Struct({
    account,
    comment: Schema.NonEmptyString.annotate({ description: "Why." }),
    createdBy: optional(
      Schema.NonEmptyString,
      "Who it says made it. The worker's silenceAuthor setting unless given."
    ),
    matchers: Schema.Array(Matcher).check(Schema.isMinLength(1)).annotate({
      description:
        "Labels an alert must have, such as alertname. An alert from grafana::alerts::list carries its labels.",
    }),
    minutes: between(1, 60 * 24 * 90).annotate({
      description:
        "How long it lasts. At most the worker's longestSilenceHours setting.",
    }),
  }),
  output: Schema.Struct({
    endsAt: Schema.String,
    id: Schema.String.annotate({
      description: "The silence's id, for grafana::silences::expire.",
    }),
  }),
});

export const expireSilence = defineFunction({
  description: "Ends a silence now, so the alerts it covered notify again.",
  error: Failure,
  id: "grafana::silences::expire",
  input: Schema.Struct({
    account,
    id: Id.annotate({
      description:
        "The silence's id, from grafana::silences::create or an alert's silencedBy.",
    }),
  }),
  output: Schema.Struct({ id: Schema.String }),
});
