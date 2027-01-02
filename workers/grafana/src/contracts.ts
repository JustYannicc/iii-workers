import { Id } from "connect/service";
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Grafana; without it the default account is used. Functions
// that change nothing say readOnly; every other one asks the person first.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { HOLDS_MARK, holdsMark } from "./secret-names.ts";
import { grafana } from "./service.ts";
import { between } from "./settings.ts";
import {
  Alert,
  AlertRule,
  AlertRuleState,
  Annotation,
  blanked,
  Dashboard,
  DashboardHit,
  Datasource,
  Labels,
  QueryRange,
  QueryResult,
} from "./shapes.ts";
import { rangeExamples, wrongRange } from "./times.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NeedsPersonApproval } from "person-approval/contract";
export { NotWhatWasApproved } from "./asking.ts";
export {
  createAnnotation,
  describeCreateAnnotation,
  describeRunQuery,
  runQuery,
} from "./change-contracts.ts";
export { QueryRange } from "./shapes.ts";
export {
  createSilence,
  describeCreateSilence,
  describeExpireSilence,
  expireSilence,
  SilenceTooLong,
} from "./silence-contracts.ts";
export {
  createInvite,
  createToken,
  describeCreateInvite,
  describeCreateToken,
  describeRevokeInvite,
  keepContactPointSecrets,
  listContactPoints,
  listInvites,
  revokeInvite,
} from "./keep.ts";
export {
  apiGet,
  apiGetThrough,
  apiSend,
  askAssistant,
  describeApiGetThrough,
  describeApiSend,
  describeAskAssistant,
  describeInstallPlugin,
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

export const searchDashboards = defineFunction({
  title: "Search dashboards",
  description:
    "Finds dashboards in a Grafana by words in their title, a tag, a folder, or starred. A full page may have more matches. Pass next_cursor as cursor with the same limit and filters until null.",
  error: Failure,
  id: "grafana::dashboards::search",
  input: Schema.Struct({
    account,
    cursor: optional(
      Schema.Int.check(Schema.isGreaterThan(0)),
      "Page number from next_cursor, starting at 1."
    ),
    folderUid: optional(Id, "Only dashboards in this folder."),
    limit: limit(5000, 50),
    query: optional(Schema.String, "Words in the title."),
    starred: optional(Schema.Boolean, "Only starred dashboards."),
    tag: optional(Schema.String, "Only dashboards with this tag."),
  }),
  output: Schema.Struct({
    dashboards: Schema.Array(DashboardHit),
    next_cursor: Schema.NullOr(Schema.Int),
  }),
  readOnly: true,
});

export const getDashboard = defineFunction({
  title: "Read a dashboard",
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
  title: "List data sources",
  description:
    "Lists a Grafana's data sources, such as Prometheus and Loki, with the uid a query needs. Grafana may cap this list without reporting its limit.",
  error: Failure,
  id: "grafana::datasources::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    datasources: Schema.Array(Datasource),
  }),
  readOnly: true,
});

export const queryDatasource = defineFunction({
  title: "Query metrics or logs",
  description:
    "Runs one PromQL or LogQL query against a Prometheus or Loki data source, as a panel would, and returns its frames as columns. Only `expr` is sent, so it cannot change anything.",
  error: Failure,
  id: "grafana::datasources::query",
  inputNames: rangeExamples,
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
  }).check(
    Schema.makeFilter((input) =>
      holdsMark(input.expr) ? HOLDS_MARK : wrongRange(input)
    )
  ),
  output: QueryResult,
  readOnly: true,
});

export const listAlertRules = defineFunction({
  title: "List alert rules",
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
  output: Schema.Struct({ blanked, rules: Schema.Array(AlertRuleState) }),
  readOnly: true,
});

export const getAlertRule = defineFunction({
  title: "Read an alert rule",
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
  title: "List alerts firing now",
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
  output: Schema.Struct({ alerts: Schema.Array(Alert), blanked }),
  readOnly: true,
});

export const listAnnotations = defineFunction({
  title: "List notes on graphs",
  description:
    "Lists annotations: the notes and marks on a Grafana's graphs, such as deploys and incidents, newest first. When more is true, older results may exist. oldest gives the earliest time returned in milliseconds.",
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
  output: Schema.Struct({
    annotations: Schema.Array(Annotation),
    blanked,
    more: Schema.Boolean,
    oldest: Schema.NullOr(Schema.Int),
  }),
  readOnly: true,
});
