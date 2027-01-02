// The contracts for how a branch is doing: its metrics over time and now, and Query Insights.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  dir,
  Failure,
  from,
  metricNames,
  OnBranch,
  optional,
  PerPage,
  period,
  tabletType,
  to,
} from "./fields.ts";
import {
  InstantMetrics,
  Metrics,
  QueryError,
  QueryPattern,
} from "./schemas.ts";

export const getMetrics = defineFunction({
  title: "Show metrics over time",
  description:
    "Time series of a PlanetScale branch's metrics: queries, latency, CPU, memory, connections, storage, replication lag and more.",
  error: Failure,
  id: "planetscale::metrics::get",
  input: Schema.Struct({
    ...OnBranch,
    from,
    keyspace: optional(Schema.String, "Only this keyspace (Vitess)."),
    metrics: metricNames(
      "queries, latency_p99 or planetscale_pods_cpu_util_percentages"
    ),
    period,
    role: optional(Schema.String, "Only this Postgres role."),
    shard: optional(Schema.String, "Only this shard."),
    steps: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })),
      "How many points each series has."
    ),
    tablet_type: tabletType,
    to,
  }),
  output: Metrics,
  readOnly: true,
});

export const getInstantMetrics = defineFunction({
  title: "Show metrics right now",
  description:
    "The current values of a PlanetScale branch's metrics, such as disk use and connections, per pod.",
  error: Failure,
  id: "planetscale::metrics::instant",
  input: Schema.Struct({
    ...OnBranch,
    metrics: metricNames(
      "planetscale_volume_usage_percentage or planetscale_postgres_connection_state"
    ),
  }),
  output: InstantMetrics,
  readOnly: true,
});

export const getQueryMetrics = defineFunction({
  title: "Show how queries do over time",
  description:
    "Time series for a PlanetScale branch's query patterns: one fingerprint's, or the top patterns' by sort.",
  error: Failure,
  id: "planetscale::metrics::queries",
  input: Schema.Struct({
    ...OnBranch,
    dir,
    fingerprint: optional(Schema.String, "Only this query pattern."),
    keyspace: optional(
      Schema.String,
      "The keyspace of the fingerprint, on a Vitess database."
    ),
    from,
    metrics: metricNames("queries or latency_p99"),
    per_page: optional(PerPage, "Without fingerprint: how many top patterns."),
    period,
    sort: optional(
      Schema.String,
      "Without fingerprint: rank patterns by this, such as totalTime."
    ),
    to,
  }),
  output: Metrics,
  readOnly: true,
});

export const listQueries = defineFunction({
  title: "List what queries cost",
  description:
    "Query Insights for a PlanetScale branch: its query patterns with counts, rows read and latency, worst first by sort. When more is true, other patterns may exist. Narrow the period or use q.",
  error: Failure,
  id: "planetscale::insights::queries",
  input: Schema.Struct({
    ...OnBranch,
    dir,
    from,
    per_page: optional(
      PerPage,
      "Most patterns, 100 unless given. Not paginated."
    ),
    period,
    q: optional(Schema.String, "Only patterns whose SQL contains this."),
    sort: optional(
      Schema.String,
      "Rank by, such as totalTime, count, rowsRead, p99Latency or errorCount."
    ),
    tablet_type: tabletType,
    to,
    type: optional(
      Schema.Literals(["SELECT", "INSERT", "UPDATE", "DELETE"]),
      "Only this kind of statement."
    ),
  }),
  output: Schema.Struct({
    more: Schema.Boolean,
    queries: Schema.Array(QueryPattern),
  }),
  readOnly: true,
});

export const listQueryErrors = defineFunction({
  title: "List query errors",
  description:
    "The query errors Query Insights saw on a PlanetScale branch. When more is true, other errors may exist. Narrow the period or use q.",
  error: Failure,
  id: "planetscale::insights::errors",
  input: Schema.Struct({
    ...OnBranch,
    dir,
    from,
    per_page: optional(
      PerPage,
      "Most errors, 100 unless given. Not paginated."
    ),
    period,
    q: optional(Schema.String, "Only errors whose message contains this."),
    sort: optional(
      Schema.Literals([
        "error",
        "lastRun",
        "count",
        "totalTime",
        "timePerQuery",
      ]),
      "Rank by."
    ),
    tablet_type: tabletType,
    to,
  }),
  output: Schema.Struct({
    errors: Schema.Array(QueryError),
    more: Schema.Boolean,
  }),
  readOnly: true,
});
