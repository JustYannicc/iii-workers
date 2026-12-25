/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the functions return: the fields this worker stands behind. Others in Grafana's answers
// are dropped.
import { Id } from "connect/service";
import { Schema } from "effect";

import { grafana } from "./service.ts";
import { between } from "./settings.ts";

export const Labels = Schema.Record(Schema.String, Schema.String);
/** A query as Grafana's data source takes it, field for field. */
export const QueryModel = Schema.Record(Schema.String, Schema.Unknown);

/** Beside every answer that carries what people store in Grafana. */
export const blanked = Schema.optionalKey(
  Schema.Array(Schema.String).annotate({
    description:
      "Where a password, a key or a token was left out, as dotted paths in this answer: [blank] stands there. A text or a model that holds it is not sent back.",
  })
);

export const DatasourceRef = Schema.Struct({
  name: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "A data source named the old way, by name, or a dashboard variable such as $datasource.",
    })
  ),
  type: Schema.optionalKey(
    Schema.String.annotate({ description: "Such as prometheus or loki." })
  ),
  uid: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The data source's uid. One that starts with $ is a dashboard variable: its value is in the dashboard's variables.",
    })
  ),
});
export type DatasourceRef = typeof DatasourceRef.Type;

export const Folder = Schema.Struct({
  title: Schema.String,
  uid: Schema.String,
});

export const DashboardHit = Schema.Struct({
  folder: Schema.optionalKey(Folder),
  starred: Schema.Boolean,
  tags: Schema.Array(Schema.String),
  title: Schema.String,
  uid: Schema.String,
  url: Schema.String.annotate({
    description: "The dashboard's path in Grafana, such as /d/abc/api.",
  }),
});

export const PanelQuery = Schema.Struct({
  datasource: Schema.optionalKey(DatasourceRef),
  expr: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The query's text when it has one: PromQL, LogQL, SQL or an expression.",
    })
  ),
  hidden: Schema.Boolean,
  model: QueryModel.annotate({
    description:
      "The query as the dashboard stores it. Pass expr to grafana::datasources::query, or this to grafana::datasources::run.",
  }),
  refId: Schema.String,
});

export const Panel = Schema.Struct({
  datasource: Schema.optionalKey(DatasourceRef),
  description: Schema.optionalKey(Schema.String),
  id: Schema.Int,
  libraryPanel: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The uid of the library panel it shows. Its queries are kept in the library, so queries is empty.",
    })
  ),
  queries: Schema.Array(PanelQuery),
  row: Schema.optionalKey(
    Schema.String.annotate({ description: "The row the panel is under." })
  ),
  title: Schema.String,
  type: Schema.String.annotate({
    description: "How it is drawn, such as timeseries, stat or table.",
  }),
});
export type Panel = typeof Panel.Type;

export const Variable = Schema.Struct({
  current: Schema.optionalKey(
    Schema.String.annotate({ description: "The value it is saved with." })
  ),
  name: Schema.String,
  query: Schema.optionalKey(Schema.String),
  type: Schema.String,
});

export const Dashboard = Schema.Struct({
  blanked,
  folder: Schema.optionalKey(Folder),
  panels: Schema.Array(Panel),
  tags: Schema.Array(Schema.String),
  time: Schema.Struct({ from: Schema.String, to: Schema.String }).annotate({
    description: "The range it opens on, such as now-6h to now.",
  }),
  title: Schema.String,
  uid: Schema.String,
  url: Schema.String,
  variables: Schema.Array(Variable),
  version: Schema.Int,
});

export const Datasource = Schema.Struct({
  isDefault: Schema.Boolean,
  name: Schema.String,
  type: Schema.String,
  uid: Schema.String,
});

export const Field = Schema.Struct({
  labels: Schema.optionalKey(Labels),
  name: Schema.String,
  type: Schema.String.annotate({
    description:
      "time (epoch milliseconds), number, string or boolean, as Grafana says.",
  }),
});

export const Frame = Schema.Struct({
  fields: Schema.Array(Field),
  name: Schema.optionalKey(Schema.String),
  rows: Schema.Int.annotate({ description: "How many rows the frame has." }),
  truncated: Schema.Boolean.annotate({
    description: "Whether values holds fewer rows than the frame has.",
  }),
  values: Schema.Array(Schema.Array(Schema.Unknown)).annotate({
    description:
      "One column per field, in the order of fields; row i is the i-th value of each column.",
  }),
});

export const QueryResult = Schema.Struct({
  error: Schema.optionalKey(
    Schema.String.annotate({ description: "Why the query failed, if it did." })
  ),
  frameCount: Schema.Int.annotate({
    description:
      "How many frames (series) the answer had; frames holds at most `frames` of them.",
  }),
  frames: Schema.Array(Frame),
  refId: Schema.String,
});

export const AlertRuleState = Schema.Struct({
  firing: Schema.Int.annotate({
    description: "How many of its alert instances are firing now.",
  }),
  folder: Schema.String,
  group: Schema.String,
  health: Schema.String.annotate({ description: "ok, nodata or error." }),
  labels: Labels,
  lastError: Schema.optionalKey(Schema.String),
  lastEvaluation: Schema.optionalKey(Schema.String),
  name: Schema.String,
  query: Schema.String,
  state: Schema.String.annotate({
    description: "firing, pending, recovering or inactive.",
  }),
  uid: Schema.optionalKey(Schema.String),
});

export const AlertRule = Schema.Struct({
  annotations: Labels,
  blanked,
  condition: Schema.String.annotate({
    description: "The refId of the query whose result decides the alert.",
  }),
  folderUid: Schema.String,
  for: Schema.String.annotate({
    description: "How long it must hold before firing, such as 5m.",
  }),
  group: Schema.String,
  labels: Labels,
  paused: Schema.Boolean,
  queries: Schema.Array(
    Schema.Struct({
      datasourceUid: Schema.String,
      expr: Schema.optionalKey(Schema.String),
      model: QueryModel,
      refId: Schema.String,
    })
  ),
  title: Schema.String,
  uid: Schema.String,
});

export const Alert = Schema.Struct({
  annotations: Labels,
  endsAt: Schema.String,
  fingerprint: Schema.String,
  labels: Labels.annotate({
    description:
      "What the alert is about; alertname is the rule's title. Silences match on these.",
  }),
  silencedBy: Schema.Array(Schema.String),
  startsAt: Schema.String,
  state: Schema.String.annotate({
    description: "active, suppressed or unprocessed.",
  }),
  url: Schema.optionalKey(
    Schema.String.annotate({ description: "Where Grafana shows its rule." })
  ),
});

export const Annotation = Schema.Struct({
  dashboardUid: Schema.optionalKey(Schema.String),
  id: Schema.Int,
  login: Schema.optionalKey(
    Schema.String.annotate({ description: "Who made it." })
  ),
  panelId: Schema.optionalKey(Schema.Int),
  tags: Schema.Array(Schema.String),
  text: Schema.String,
  time: Schema.Int.annotate({ description: "Epoch milliseconds." }),
  timeEnd: Schema.optionalKey(
    Schema.Int.annotate({
      description: "Epoch milliseconds, for a region rather than a moment.",
    })
  ),
});

export const Matcher = Schema.Struct({
  equal: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "false to match labels that are not this value. true if left out.",
    })
  ),
  name: Schema.NonEmptyString.annotate({ description: "A label name." }),
  regex: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true when value is a regular expression. false if left out.",
    })
  ),
  value: Schema.String,
});

const { account } = grafana;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));
const limit = (most: number, usual: number) =>
  optional(between(1, most), `Most to return, ${usual} unless given.`);

// What every query takes besides the query itself.
export const QueryRange = Schema.Struct({
  account,
  datasource: Id.annotate({
    description: "The data source's uid, from grafana::datasources::list.",
  }),
  frames: limit(10_000, 50),
  from: optional(
    Schema.String,
    "Where the range starts: now-1h, a time such as 2026-12-24T08:00:00Z, or epoch milliseconds. now-1h unless given."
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
