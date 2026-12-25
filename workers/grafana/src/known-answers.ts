// The GETs whose answer is known though another system has a part in it, each by name: an approval
// says that a call may be made, not that its answer may be read, so what a plugin, a data source or
// grafana.com answers at any other path is not read at all. Where Grafana reads the other system's
// answer into its own types and writes it again, that is what comes back
// (https://github.com/grafana/grafana/blob/v12.0.0/pkg/services/ngalert/api/lotex_ruler.go, and
// lotex_prom.go and lotex_am.go beside it). Where a plugin answers itself, only the fields named here
// do: https://prometheus.io/docs/prometheus/latest/querying/api/,
// https://grafana.com/docs/loki/latest/reference/loki-http-api/ and
// https://github.com/grafana/slo-openapi-client/blob/main/openapi.yaml. Data, and pure.
import { Schema } from "effect";

import { climbs, matcherOf } from "./api-reads.ts";

const optional = Schema.optionalKey;
const texts = Schema.Array(Schema.String);
const labels = Schema.Record(Schema.String, Schema.String);

const Names = Schema.Struct({
  data: optional(Schema.NullOr(texts)),
  status: optional(Schema.String),
});
const Series = Schema.Struct({
  data: optional(Schema.NullOr(Schema.Array(labels))),
  status: optional(Schema.String),
});
const Metadata = Schema.Struct({
  data: Schema.Record(
    Schema.String,
    Schema.Array(
      Schema.Struct({
        help: optional(Schema.String),
        type: optional(Schema.String),
        unit: optional(Schema.String),
      })
    )
  ),
  status: optional(Schema.String),
});
const Volume = Schema.Struct({
  bytes: Schema.Finite,
  chunks: Schema.Finite,
  entries: Schema.Finite,
  streams: Schema.Finite,
});
/** Its message and details are the plugin's own words, which can hold an address with a key in it. */
const Health = Schema.Struct({ status: Schema.String });

const Metric = Schema.Struct({
  prometheusMetric: Schema.String,
  type: optional(Schema.String),
});
const Threshold = Schema.Struct({
  operator: Schema.String,
  value: Schema.Finite,
});
/** An SLO without its alerts, and without the queries of other data sources, which hold anything. */
const Slo = Schema.Struct({
  description: optional(Schema.String),
  destinationDatasource: optional(
    Schema.Struct({
      type: optional(Schema.String),
      uid: optional(Schema.String),
    })
  ),
  labels: optional(
    Schema.NullOr(
      Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String }))
    )
  ),
  name: Schema.String,
  objectives: Schema.Array(
    Schema.Struct({ value: Schema.Finite, window: Schema.String })
  ),
  query: Schema.Struct({
    failureRatio: optional(
      Schema.Struct({
        failureMetric: Metric,
        groupByLabels: optional(Schema.NullOr(texts)),
        totalMetric: Metric,
      })
    ),
    failureThreshold: optional(
      Schema.Struct({
        failureThresholdExpression: Schema.String,
        groupByLabels: optional(Schema.NullOr(texts)),
        threshold: Threshold,
      })
    ),
    freeform: optional(Schema.Struct({ query: Schema.String })),
    ratio: optional(
      Schema.Struct({
        groupByLabels: optional(Schema.NullOr(texts)),
        successMetric: Metric,
        totalMetric: Metric,
      })
    ),
    threshold: optional(
      Schema.Struct({
        groupByLabels: optional(Schema.NullOr(texts)),
        threshold: Threshold,
        thresholdExpression: Schema.String,
      })
    ),
    type: Schema.String,
  }),
  uuid: Schema.String,
});

const PROMETHEUS = [
  "grafana-amazonprometheus-datasource",
  "grafana-azureprometheus-datasource",
  "prometheus",
] as const;
const LOKI = ["loki"] as const;

export type Kept =
  | typeof Health
  | typeof Metadata
  | typeof Names
  | typeof Schema.Json
  | typeof Series
  | typeof Slo
  | typeof Volume
  | typeof Slos;
const Slos = Schema.Struct({ slos: Schema.Array(Slo) });

interface Known {
  /** The kinds of data source whose answer it is; any where Grafana itself answers. */
  readonly kinds?: readonly string[];
  readonly path: string;
  readonly keeps: Kept;
}

/** Grafana's own answer, whoever it asked for it. */
const own = (path: string): Known => ({ path, keeps: Schema.Json });
const behind = (
  kinds: readonly string[],
  path: string,
  keeps: Kept
): Known => ({ kinds, path: `datasources/uid/{uid}/resources/${path}`, keeps });

const SLO = "plugins/grafana-slo-app/resources/v1/slo";

export const LISTED = [
  { path: "datasources/uid/{uid}/health", keeps: Health },
  behind(PROMETHEUS, "api/v1/labels", Names),
  behind(PROMETHEUS, "api/v1/label/{label}/values", Names),
  behind(PROMETHEUS, "api/v1/metadata", Metadata),
  behind(PROMETHEUS, "api/v1/series", Series),
  behind(LOKI, "index/stats", Volume),
  behind(LOKI, "label/{label}/values", Names),
  behind(LOKI, "labels", Names),
  behind(LOKI, "series", Series),
  own("alertmanager/{uid}/api/v2/alerts"),
  own("alertmanager/{uid}/api/v2/alerts/groups"),
  own("alertmanager/{uid}/api/v2/silence/{uid}"),
  own("alertmanager/{uid}/api/v2/silences"),
  own("prometheus/{uid}/api/v1/alerts"),
  own("prometheus/{uid}/api/v1/rules"),
  own("ruler/{uid}/api/v1/rules"),
  own("ruler/{uid}/api/v1/rules/{name}"),
  own("ruler/{uid}/api/v1/rules/{name}/{name}"),
  own("access-control/datasources/{uid}"),
  own("datasources/{uid}/cache"),
  // Which external Alertmanagers there are: a sign-in in an address is blank.
  own("v1/ngalert"),
  own("v1/ngalert/alertmanagers"),
  { path: SLO, keeps: Slos },
  { path: `${SLO}/{uid}`, keeps: Slo },
].map((known: Known) => ({ ...known, matches: matcherOf(known.path) }));

/** What is known of the answer to a GET of this path; undefined for one that is not read. */
export const knownAt = (path: string) =>
  climbs(path) ? undefined : LISTED.find(({ matches }) => matches(path));
