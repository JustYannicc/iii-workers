// What is known of a query as Grafana stores it: which kinds of data source have fields nobody has to
// guess at, which fields any query has, and what stands around one. Data, and pure.
import type { Schema } from "effect";
import { Predicate } from "effect";

import { isSecretName, isText } from "./secret-names.ts";

export type Json = typeof Schema.Json.Type;
export type Row = Readonly<Record<string, Json>>;

// The answer is JSON already: these look at one level of it, not at all below.
export const isList = (value: Json | undefined): value is readonly Json[] =>
  Array.isArray(value);
export const isRow = (value: Json | undefined): value is Row =>
  Predicate.isObject(value) && !Array.isArray(value);

/** Grafana's own expressions, which it keeps as queries of a data source by this name. */
const EXPRESSIONS = "__expr__";
const GRAFANA = "grafana";
/** Kinds of data source whose queries are known field for field, none of which is a secret. */
export const KNOWN_KINDS: ReadonlySet<string> = new Set([
  EXPRESSIONS,
  GRAFANA,
  "grafana-amazonprometheus-datasource",
  "grafana-azureprometheus-datasource",
  "grafana-postgresql-datasource",
  "loki",
  "mssql",
  "mysql",
  "postgres",
  "prometheus",
]);
/** What a kind that is known is called, for an answer whose fields are known already. */
export const KNOWN = "prometheus";
/** Of any other kind's query, the text of the query and what is said of how it runs. */
export const KEPT: ReadonlySet<string> = new Set([
  "alias",
  "dataset",
  "editorMode",
  "exemplar",
  "expr",
  "expression",
  "format",
  "hide",
  "instant",
  "interval",
  "intervalFactor",
  "intervalMs",
  "legendFormat",
  "limit",
  "maxDataPoints",
  "maxLines",
  "panelId",
  "query",
  "queryType",
  "range",
  "rawQuery",
  "rawSql",
  "refId",
  "resultFormat",
  "step",
  "table",
  "target",
  "type",
]);
/** Where a query keeps its text, which is handed on exactly as it is stored. */
export const TEXTS: ReadonlySet<string> = new Set([
  "__legacyStringValue",
  "definition",
  "expr",
  "expression",
  "failureThresholdExpression",
  "prometheusMetric",
  "query",
  "rawQuery",
  "rawSql",
  "stream",
  "target",
  "thresholdExpression",
  "whereString",
]);
/** Of an annotation on a dashboard, beside those. */
export const OF_ANNOTATION: ReadonlySet<string> = new Set([
  ...KEPT,
  "builtIn",
  "enable",
  "iconColor",
  "name",
]);
export const OF_DATASOURCE: ReadonlySet<string> = new Set([
  "name",
  "type",
  "uid",
]);
/** What Grafana puts around a query, in an alert rule, a dashboard and this worker's answers. */
const AROUND: ReadonlySet<string> = new Set([
  "datasource",
  "datasourceUID",
  "datasourceUid",
  "expr",
  "hidden",
  "model",
  "query",
  "queryType",
  "refId",
  "relativeTimeRange",
  "source",
]);
/** The same in a newer dashboard, whose query says its kind outside. */
export const AROUND_SPEC: ReadonlySet<string> = new Set([
  "datasource",
  "group",
  "kind",
  "spec",
  "version",
]);
export const hasOnly = (row: Row, names: ReadonlySet<string>) =>
  Object.keys(row).every((name) => names.has(name));
export const isAround = (row: Row) =>
  (isRow(row.model) || isRow(row.query)) && hasOnly(row, AROUND);

/** The kinds a dashboard's variable is of; a newer one is known by its current value. */
const VARIABLES: ReadonlySet<string> = new Set([
  "adhoc",
  "constant",
  "custom",
  "datasource",
  "interval",
  "query",
  "switch",
  "textbox",
]);
/** What a dashboard's variable keeps its value in. */
const OF_VARIABLE = [
  "allValue",
  "current",
  "default",
  "defaultValue",
  "definition",
  "options",
  "query",
  "text",
  "value",
] as const;
/** What a row says beside its own name that is as secret as the name. A filter's value is a label's. */
export const besideName = (row: Row): readonly string[] => {
  const { key, name, operator, type } = row;
  const isSecret = [key, name].some((one) => isText(one) && isSecretName(one));
  if (!isSecret || operator !== undefined) {
    return [];
  }
  const isVariable =
    row.current !== undefined || (isText(type) && VARIABLES.has(type));
  return isVariable ? OF_VARIABLE : ["text", "value"];
};

/** What an old dashboard calls Grafana's own data source; a person can call another `grafana`. */
const BY_NAME = "-- Grafana --";
/** Grafana's own two, by the uids it gives them: https://github.com/grafana/grafana/blob/v12.0.0/pkg/expr/service.go */
const OWN: ReadonlyMap<Json | undefined, string> = new Map([
  ["-100", EXPRESSIONS],
  [EXPRESSIONS, EXPRESSIONS],
  ["grafana", GRAFANA],
  [BY_NAME, GRAFANA],
]);
/** Which kind of data source a row says it is of; undefined where it says nothing. */
export const kindOf = ({ datasource, datasourceUID, datasourceUid }: Row) => {
  if (datasource === undefined || datasource === null) {
    return OWN.get(datasourceUid) ?? OWN.get(datasourceUID);
  }
  if (!isRow(datasource)) {
    return datasource === BY_NAME ? GRAFANA : "";
  }
  const { type, uid } = datasource;
  return OWN.get(uid) ?? (isText(type) ? type : "");
};
/** Whether the names in a field are what a person's data holds, and say nothing of what stands beside. */
export const holdsNames = ({ type }: Row, key: string) =>
  key.endsWith("ByName") || (key === "options" && type === "value");
/** A name beside its value in a list of such pairs. */
export const isSecretPair = (value: Json): value is readonly [string, Json] =>
  isList(value) &&
  value.length === 2 &&
  isText(value[0]) &&
  isSecretName(value[0]);
/** An enum of Grafana's about a plugin, not a signature. */
export const SIGNED: ReadonlySet<Json> = new Set([
  "internal",
  "invalid",
  "modified",
  "unsigned",
  "valid",
]);

/** Whether a field of a row holds a query. */
export const holdsQuery = (row: Row, key: string) =>
  key === "target" ||
  key === "query" ||
  // A library element keeps a panel there, and says which kind of element it is.
  (key === "model" && !Predicate.isNumber(row.kind));
