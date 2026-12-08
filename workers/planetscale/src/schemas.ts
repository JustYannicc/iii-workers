/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What PlanetScale answers with, cut to the fields this worker stands behind. Fields of an answer
// not named here are dropped.
import { Schema } from "effect";

/** One page of a list as PlanetScale answers it; `next_page` is null on the last page. */
export const listOf = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    data: Schema.Array(item),
    next_page: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  });

const Kind = Schema.String.annotate({
  description: "mysql (Vitess), postgresql or neki.",
});
const When = Schema.String.annotate({ description: "An ISO 8601 time." });
const Actor = Schema.NullOr(Schema.Struct({ display_name: Schema.String }));
const Region = Schema.Struct({
  display_name: Schema.String,
  slug: Schema.String,
});

export const Organization = Schema.Struct({
  created_at: When,
  database_count: Schema.Int,
  id: Schema.String,
  name: Schema.String,
  plan: Schema.String,
  sso: Schema.Boolean,
});

export const Database = Schema.Struct({
  branches_count: Schema.Int,
  created_at: When,
  default_branch: Schema.String,
  deletion_protected: Schema.Boolean,
  development_branches_count: Schema.Int,
  html_url: Schema.String,
  id: Schema.String,
  insights_enabled: Schema.Boolean,
  kind: Kind,
  name: Schema.String,
  plan: Schema.String,
  production_branches_count: Schema.Int,
  ready: Schema.Boolean,
  region: Region,
  require_approval_for_deploy: Schema.Boolean,
  schema_last_updated_at: Schema.NullOr(When),
  sharded: Schema.Boolean,
  state: Schema.String,
  updated_at: When,
});

export const Branch = Schema.Struct({
  cluster_name: Schema.String.annotate({
    description: "The cluster size, such as PS-10.",
  }),
  created_at: When,
  deletion_protected: Schema.Boolean,
  has_replicas: Schema.Boolean,
  html_url: Schema.String,
  id: Schema.String,
  kind: Kind,
  name: Schema.String,
  parent_branch: Schema.NullOr(Schema.String),
  production: Schema.Boolean,
  ready: Schema.Boolean,
  region: Region,
  safe_migrations: Schema.Boolean,
  schema_last_updated_at: Schema.NullOr(When),
  shard_count: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  sharded: Schema.Boolean,
  state: Schema.String,
  updated_at: When,
});

/** A time series: `[unix seconds, value]` pairs, the value null where nothing was measured. */
export const Series = Schema.Struct({
  label: Schema.String,
  labels: Schema.Record(Schema.String, Schema.Unknown).annotate({
    description:
      "What the series is of, such as tablet_type: primary; values as PlanetScale gives them.",
  }),
  metric: Schema.String,
  points: Schema.Array(Schema.Array(Schema.NullOr(Schema.Finite))).annotate({
    description: "[unix seconds, value] pairs.",
  }),
});

export const Metrics = Schema.Struct({
  end_date: When,
  interval: Schema.Int.annotate({
    description: "Seconds between two points.",
  }),
  series: Schema.Array(Series),
  start_date: When,
});

export const InstantMetrics = Schema.Struct({
  metrics: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      metric: Schema.String,
      values: Schema.Array(
        Schema.Struct({
          pod: Schema.optionalKey(Schema.NullOr(Schema.String)),
          role: Schema.optionalKey(
            Schema.NullOr(Schema.String).annotate({
              description: "primary or replica.",
            })
          ),
          value: Schema.Finite,
        })
      ),
    })
  ),
});

export const QueryPattern = Schema.Struct({
  error_count: Schema.Int,
  fingerprint: Schema.String,
  id: Schema.String,
  keyspace: Schema.String,
  last_run_at: Schema.NullOr(When),
  max_latency: Schema.Finite,
  normalized_sql: Schema.String,
  p50_latency: Schema.Finite,
  p99_latency: Schema.Finite,
  query_count: Schema.Int,
  rows_read_per_returned: Schema.Finite,
  statement_type: Schema.String,
  sum_rows_affected: Schema.Finite,
  sum_rows_read: Schema.Finite,
  sum_rows_returned: Schema.Finite,
  sum_total_duration_millis: Schema.Finite,
  sum_total_duration_percent: Schema.Finite,
  tables: Schema.Array(Schema.String),
  time_per_query: Schema.Finite.annotate({
    description: "Milliseconds per run, on average.",
  }),
});

export const QueryError = Schema.Struct({
  error_count: Schema.Int,
  error_fingerprint: Schema.String,
  error_message: Schema.String,
  id: Schema.String,
  started_at: When.annotate({ description: "When it last happened." }),
  time_per_query: Schema.Finite,
  total_duration_millis: Schema.Finite,
});

const Settings = Schema.Record(Schema.String, Schema.Unknown).annotate({
  description: "The branch's parameters as PlanetScale reports them.",
});

export const ChangeRequest = Schema.Struct({
  actor: Actor,
  cluster_name: Schema.String,
  completed_at: Schema.NullOr(When),
  created_at: When,
  id: Schema.String,
  parameters: Schema.optionalKey(Settings),
  previous_cluster_name: Schema.String,
  previous_parameters: Schema.optionalKey(Settings),
  previous_replicas: Schema.Int,
  previous_version: Schema.optionalKey(Schema.NullOr(Schema.String)),
  replicas: Schema.Int,
  started_at: Schema.NullOr(When),
  state: Schema.String.annotate({
    description: "queued, pending, resizing, canceled or completed.",
  }),
  version: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const Parameter = Schema.Struct({
  category: Schema.NullOr(Schema.String),
  default_value: Schema.NullOr(Schema.String),
  description: Schema.String,
  display_name: Schema.String,
  internal: Schema.Boolean.annotate({
    description: "Whether it cannot be changed.",
  }),
  max: Schema.optionalKey(Schema.NullOr(Schema.String)),
  min: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.String,
  namespace: Schema.String.annotate({
    description: "patroni, pgbouncer or pgconf.",
  }),
  parameter_type: Schema.String,
  restart: Schema.Boolean.annotate({
    description: "Whether changing it restarts the server.",
  }),
  value: Schema.NullOr(Schema.String),
});

/** A database role. Its password is never part of it: PlanetScale shows it once, at creation. */
export const Role = Schema.Struct({
  access_host_url: Schema.String.annotate({
    description: "The host to connect to.",
  }),
  created_at: When,
  database_name: Schema.String,
  default: Schema.Boolean,
  expired: Schema.Boolean,
  expires_at: Schema.NullOr(When),
  id: Schema.String,
  inherited_roles: Schema.Array(Schema.String),
  name: Schema.String,
  ready: Schema.Boolean,
  ttl: Schema.NullOr(Schema.Int),
  username: Schema.String,
});

export const Backup = Schema.Struct({
  completed_at: Schema.NullOr(When),
  created_at: When,
  expires_at: Schema.NullOr(When),
  id: Schema.String,
  name: Schema.String,
  protected: Schema.Boolean,
  size: Schema.Finite.annotate({ description: "Bytes." }),
  started_at: Schema.NullOr(When),
  state: Schema.String,
});

export const DeployRequest = Schema.Struct({
  actor: Actor,
  approved: Schema.Boolean,
  branch: Schema.String,
  closed_at: Schema.NullOr(When),
  created_at: When,
  deployed_at: Schema.NullOr(When),
  deployment_state: Schema.String,
  html_url: Schema.String,
  id: Schema.String,
  into_branch: Schema.String,
  notes: Schema.String,
  num_comments: Schema.Int,
  number: Schema.Int,
  state: Schema.String.annotate({ description: "open or closed." }),
  updated_at: When,
});

export const ClusterSize = Schema.Struct({
  architecture: Schema.optionalKey(Schema.NullOr(Schema.String)),
  cpu: Schema.String,
  development: Schema.Boolean,
  display_name: Schema.String,
  enabled: Schema.Boolean,
  metal: Schema.Boolean,
  name: Schema.String,
  production: Schema.Boolean,
  provider: Schema.NullOr(Schema.String),
  ram: Schema.Finite.annotate({ description: "Bytes." }),
  rate: Schema.optionalKey(
    Schema.NullOr(Schema.Finite).annotate({
      description: "Price per month, when rates were asked for.",
    })
  ),
  replica_rate: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  storage: Schema.NullOr(Schema.Finite),
});
