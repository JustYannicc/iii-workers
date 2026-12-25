// What a chart loses when Google puts a new form in the place of the one it has: updateChartSpec has
// no field mask, so whatever the new form leaves out is gone.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request#updatechartspecrequest
import { ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import type { Request } from "./batch-names.ts";
import { OF_CHART } from "./contracts/replaces.ts";
import { idOf, isThing } from "./google-things.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));

const Charts = Schema.Struct({
  sheets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        charts: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              chartId: Schema.optionalKey(Schema.Int),
              spec: Schema.optionalKey(Schema.Json),
            })
          )
        ),
      })
    )
  ),
});

/** Google has a color twice, once as its style: either says it. */
const twinOf = (name: string) =>
  name.endsWith("ColorStyle") ? name.slice(0, -"Style".length) : `${name}Style`;

/** One value to a person, whose zeros and open ends Google leaves out: a color, or where data is read. */
const isOneValue = (name: string | undefined) =>
  name === "sourceRange" || /color(?:Style)?$/iu.test(name ?? "");

/** The fields, by their path, that `was` has and `given` leaves out; a list that gets shorter is one. */
const lostFrom = (
  was: Json,
  given: Json | undefined,
  path: readonly string[] = []
): readonly string[] => {
  const lost = [path.join(".")];
  if (given === undefined || given === null) {
    return lost;
  }
  if (isList(was)) {
    return isList(given) && given.length >= was.length
      ? was.flatMap((each, at) => lostFrom(each, given[at], path))
      : lost;
  }
  if (!isThing(was) || isOneValue(path.at(-1))) {
    return [];
  }
  return isThing(given)
    ? Object.entries(was).flatMap(([name, held]) =>
        given[name] === undefined &&
        isOneValue(name) &&
        given[twinOf(name)] !== undefined
          ? []
          : lostFrom(held, given[name], [...path, name])
      )
    : lost;
};

const refused = (reason: string, status: number) =>
  new ServiceRefused({
    reason: `${reason}, and nothing was changed`,
    service: service.service.name,
    status,
  });

/** Refuses a batch whose charts lose something else than the call says. */
export const keepsCharts = Effect.fnUntraced(function* keepsCharts(
  account: string | undefined,
  spreadsheet: string,
  requests: readonly Request[],
  resets: readonly string[] = []
) {
  const changed = requests.flatMap(({ updateChartSpec }) =>
    isThing(updateChartSpec) ? [updateChartSpec] : []
  );
  if (changed.length === 0) {
    return;
  }
  const { sheets = [] } = yield* service
    .send({
      account,
      method: "GET",
      params: { spreadsheetId: spreadsheet },
      path: SPREADSHEET,
      query: { fields: "sheets(charts(chartId,spec))", includeGridData: false },
    })
    .pipe(service.as(Charts));
  const charts = new Map(
    sheets.flatMap((sheet) =>
      (sheet.charts ?? []).map(({ chartId, spec }) => [idOf(chartId), spec])
    )
  );
  const lost = new Set<string>();
  for (const { chartId, spec } of changed) {
    const was = charts.get(idOf(chartId));
    if (was === undefined) {
      return yield* refused(
        "updateChartSpec names a chart that Google does not show there, so what it would lose is not known: give a new chart whole in addChart",
        404
      );
    }
    if (isThing(was) && was.dataSourceChartProperties !== undefined) {
      return yield* refused(
        "the chart shows a connected database, whose connection a person set up: change it in Google Sheets",
        403
      );
    }
    for (const field of lostFrom(was, spec)) {
      lost.add(field === "" ? "updateChartSpec.spec" : `${OF_CHART}${field}`);
    }
  }
  const said = new Set(resets.filter((field) => field.startsWith(OF_CHART)));
  const unsaid = [...lost].filter((field) => !said.has(field));
  if (unsaid.length > 0) {
    return yield* refused(
      `the chart would lose ${unsaid.join(", ")}: give them as google-sheets::spreadsheets::structure has them, or say them in resets`,
      409
    );
  }
  if (said.size > lost.size) {
    return yield* refused(
      "resets names something the chart does not lose",
      409
    );
  }
});
