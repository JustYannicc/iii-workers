// A note on graphs others see, and a query that may do more than read: both ask the person.
import { Id } from "connect/service";
import { Schema } from "effect";
import * as Predicate from "effect/Predicate";

import { AskFailure, asking } from "./asking.ts";
import { heldBy, heldByKeys, lineHolding } from "./query-words.ts";
import { HOLDS_MARK, holdsMark } from "./secret-names.ts";
import { grafana } from "./service.ts";
import { QueryModel, QueryRange, QueryResult } from "./shapes.ts";
import { rangeExamples, rangeOf, wrongRange } from "./times.ts";
import { fitted, idBeside, isShown, json, quoted, whole } from "./words.ts";

const { account } = grafana;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));
const READS =
  "The person reads it when approving, and nothing is sent when Grafana has it otherwise.";

/** The last moment a date can hold, in epoch milliseconds. */
const LAST = 8_640_000_000_000_000;
const epoch = (description: string) =>
  optional(
    Schema.Int.check(Schema.isBetween({ maximum: LAST, minimum: 0 })),
    `${description}, in epoch milliseconds.`
  );
const at = (time: number) => new Date(time).toISOString();

export const {
  contract: createAnnotation,
  describe: describeCreateAnnotation,
} = asking({
  title: "Add a note to graphs",
  description:
    "Writes an annotation: a note on a Grafana's graphs at a time or over a range, such as a deploy. Everyone who sees the graphs reads it, on a dashboard shared by link possibly anyone. Without a dashboard it shows wherever its tags are asked for.",
  error: AskFailure,
  id: "grafana::annotations::create",
  input: Schema.Struct({
    account,
    dashboardTitle: optional(
      Schema.NonEmptyString,
      `What the dashboard is called; needed with dashboardUid. ${READS}`
    ),
    dashboardUid: optional(Id, "The dashboard it belongs to."),
    panelId: optional(
      Schema.Int,
      "The panel it belongs to, with dashboardUid."
    ),
    panelTitle: optional(
      Schema.String,
      `What the panel is called, empty when it has no title; needed with panelId. ${READS}`
    ),
    tags: optional(Schema.Array(Schema.String), "Tags, such as deploy."),
    text: Schema.NonEmptyString.annotate({ description: "What happened." }),
    time: epoch("When; now unless given"),
    timeEnd: epoch("The end, for a range rather than a moment"),
  }),
  line: (input) =>
    fitted((most) => {
      const place =
        input.dashboardUid === undefined
          ? "every graph that asks for its tags"
          : `the dashboard ${whole(input.dashboardTitle ?? "")} (${input.dashboardUid})`;
      const panel =
        input.panelId === undefined
          ? ""
          : `, panel ${whole(input.panelTitle ?? "")} (${input.panelId})`;
      const when = input.time === undefined ? "now" : at(input.time);
      const until =
        input.timeEnd === undefined ? "" : ` until ${at(input.timeEnd)}`;
      const tags =
        input.tags === undefined
          ? ""
          : `, tags ${input.tags.map(whole).join(", ") || "none"}`;
      return `Write ${quoted(input.text, most)} in Grafana on ${place}${panel}, at ${when}${until}${tags}. Everyone who sees them reads it`;
    }, input.account),
  output: Schema.Struct({ id: Schema.Int }),
  wrong: (input) => {
    if (holdsMark(JSON.stringify([input.text, input.tags]))) {
      return HOLDS_MARK;
    }
    if (
      (input.dashboardUid === undefined) !==
      (input.dashboardTitle === undefined)
    ) {
      return "dashboardUid and dashboardTitle go together";
    }
    if ((input.panelId === undefined) !== (input.panelTitle === undefined)) {
      return "panelId and panelTitle go together";
    }
    return input.panelId !== undefined && input.dashboardUid === undefined
      ? "a panel needs its dashboard: give dashboardUid too"
      : undefined;
  },
});

const isModel = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

/** What a query calls its answer: no part of what the data source runs. */
const LABELS: ReadonlySet<string> = new Set([
  "alias",
  "aliasBy",
  "description",
  "displayName",
  "format",
  "label",
  "legendFormat",
  "name",
  "title",
]);

/** Every text a query has the data source run, as that reads it: in JSON a line break hides a word. */
const textsIn = (model: typeof QueryModel.Type): readonly string[] =>
  Object.entries(model).flatMap(([key, value]) => {
    if (Predicate.isString(value)) {
      return LABELS.has(key) ? [] : [value];
    }
    const inner = Array.isArray(value)
      ? Object.fromEntries(value.entries())
      : value;
    return isModel(inner) ? textsIn(inner) : [];
  });

/** What the worker sets itself, whatever a model says of it. */
const OWN: ReadonlySet<string> = new Set([
  "datasource",
  "maxDataPoints",
  "refId",
]);
/** A query as it is sent: a model without what the worker sets itself. */
export const queryOf = (model: typeof QueryModel.Type) =>
  Object.fromEntries(Object.entries(model).filter(([key]) => !OWN.has(key)));

/** The data source a model names, by uid, or the old way by name; a dashboard's variable names none. */
const namedIn = ({ datasource }: typeof QueryModel.Type) => {
  const name = isModel(datasource) ? datasource.uid : datasource;
  return Predicate.isString(name) && !name.startsWith("$") ? name : undefined;
};

const RunQuery = Schema.Struct({
  ...QueryRange.fields,
  datasourceName: Schema.NonEmptyString.annotate({
    description: `What the data source is called, from grafana::datasources::list. ${READS}`,
  }),
  model: QueryModel.annotate({
    description:
      'The query as the data source takes it, such as {"rawSql":"select …","format":"table"}.',
  }),
});

/**
 * A range of its own a query may carry: newer Grafanas can take it in place of the call's. `_timeRange`
 * is what Grafana 12.3 calls it.
 */
const RANGES = ["timeRange", "_timeRange"] as const;
/** Two pieces of the line, and the same in fewer characters where it is full. */
const SAID = { limit: "max ", rights: "data source's own rights" };
const SAID_SHORT = { limit: "≤", rights: "data source's rights" };

const runLine = (input: typeof RunQuery.Type) => {
  const query = queryOf(input.model);
  const written = JSON.stringify(query);
  const most = [
    input.maxDataPoints === undefined
      ? undefined
      : `${input.maxDataPoints} points`,
    input.rows === undefined ? undefined : `${input.rows} rows`,
    input.frames === undefined ? undefined : `${input.frames} frames`,
  ].filter((one) => one !== undefined);
  const name = whole(input.datasourceName);
  const held = [...heldBy(textsIn(query)), ...heldByKeys(written)];
  // Whether the query asks for its range nobody can tell from its words, so that is always said.
  const lineIn = ({ limit, rights }: typeof SAID) =>
    lineHolding(
      held,
      input.account,
      (room, id) =>
        `Query Grafana's ${name}${idBeside(input.datasource, id)}, ${rangeOf(input) ?? "at no time"} if used${most.length === 0 ? "" : `, ${limit}${most.join("/")}`}: ${json(written, room * 3 - 16)}. Runs with the ${rights}: may change data`
    );
  const line = lineIn(SAID);
  return isShown(line) ? line : lineIn(SAID_SHORT);
};

export const { contract: runQuery, describe: describeRunQuery } = asking({
  title: "Run any query",
  description:
    "Runs one query exactly as given, for data sources queried with something other than expr: SQL, InfluxQL, Graphite, or a panel query's model from grafana::dashboards::get. Some data sources can change or delete data this way (SQL with a database user that may write), and Grafana does not check, so the person is asked. One with a text over 256 characters runs only where the person was shown the whole call (not_shown_in_full otherwise). What the model says of datasource, refId and maxDataPoints is left out: the call says it.",
  error: AskFailure,
  id: "grafana::datasources::run",
  inputNames: rangeExamples,
  input: RunQuery,
  line: runLine,
  output: QueryResult,
  wrong: (input) => {
    const range = wrongRange(input);
    if (range !== undefined) {
      return range;
    }
    if (holdsMark(JSON.stringify(input.model))) {
      return HOLDS_MARK;
    }
    const own = RANGES.find((name) => Object.hasOwn(input.model, name));
    if (own !== undefined) {
      return `its model has a time range of its own: leave ${own} out, and give from and to`;
    }
    const named = namedIn(input.model);
    if (
      named !== undefined &&
      named !== input.datasource &&
      named !== input.datasourceName
    ) {
      return `its model names another data source, ${quoted(named, 40, whole)}, than the call`;
    }
    return Object.hasOwn(input.model, "datasourceId")
      ? "its model names a data source by its number, which may be another than the call's: leave datasourceId out"
      : undefined;
  },
});
