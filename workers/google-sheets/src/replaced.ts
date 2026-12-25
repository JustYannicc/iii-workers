// What a chart, or a tab's one filter, loses when Google puts a new form in its place: updateChartSpec
// and setBasicFilter have no field mask, so whatever the new form leaves out is gone. The batch is held
// to what it says of that, read right before it goes out.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request
import { ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import type { Request } from "./batch-names.ts";
import { saidWrongly } from "./contracts/masks.ts";
import { OF_CHART, OF_FILTER } from "./contracts/replaces.ts";
import { idOf, isThing, Thing } from "./google-things.ts";
import type { GoogleThing } from "./google-things.ts";
import { SPREADSHEET } from "./google.ts";
import { lostFrom } from "./losses.ts";
import { service } from "./service.ts";

const isList = Schema.is(Schema.Array(Schema.Json));

const Id = Schema.optionalKey(Schema.Int);
const Sheet = Schema.Struct({
  basicFilter: Schema.optionalKey(Thing),
  charts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ chartId: Id, spec: Schema.optionalKey(Schema.Json) })
    )
  ),
  properties: Schema.optionalKey(Schema.Struct({ sheetId: Id })),
  tables: Schema.optionalKey(
    Schema.Array(Schema.Struct({ tableId: Schema.optionalKey(Schema.String) }))
  ),
});
const Sheets = Schema.Struct({
  sheets: Schema.optionalKey(Schema.Array(Sheet)),
});
type There = readonly (typeof Sheet.Type)[];

const refused = (reason: string, status: number) =>
  new ServiceRefused({
    reason: `${reason}, and nothing was changed`,
    service: service.service.name,
    status,
  });

const chartLosses = Effect.fnUntraced(function* chartLosses(
  { chartId, spec }: GoogleThing,
  there: There
) {
  const was = there
    .flatMap(({ charts = [] }) => charts)
    .find((chart) => idOf(chart.chartId) === idOf(chartId))?.spec;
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
  return lostFrom(was, spec).map((field) =>
    field === "" ? `${OF_CHART}spec` : `${OF_CHART}${field}`
  );
});

/** A filter's criteria by the column they are for, from either of Google's two forms. */
const byColumn = ({ criteria, filterSpecs }: GoogleThing): GoogleThing => {
  if (!isList(filterSpecs) || filterSpecs.length === 0) {
    return isThing(criteria) ? criteria : {};
  }
  return Object.fromEntries(
    filterSpecs.flatMap((one) =>
      isThing(one)
        ? [[idOf(one.columnIndex), one.filterCriteria ?? {}] as const]
        : []
    )
  );
};
const inOneForm = (filter: GoogleThing): GoogleThing => {
  const { criteria: _, filterSpecs: _also, ...rest } = filter;
  return { ...rest, criteria: byColumn(filter) };
};

/** The tab a filter is on: its range's, or its table's. */
const tabOf = ({ range, tableId }: GoogleThing, there: There) =>
  tableId === undefined
    ? there.find(
        ({ properties }) =>
          idOf(properties?.sheetId) ===
          idOf(isThing(range) ? range.sheetId : undefined)
      )
    : there.find(({ tables = [] }) =>
        tables.some((table) => table.tableId === tableId)
      );

const filterLosses = Effect.fnUntraced(function* filterLosses(
  { filter: given }: GoogleThing,
  there: There,
  cleared: ReadonlySet<string>
) {
  const filter = isThing(given) ? given : {};
  const tab = tabOf(filter, there);
  if (tab === undefined) {
    return yield* refused(
      "setBasicFilter names a tab or a table that Google does not show there, so what its filter would lose is not known",
      404
    );
  }
  const was = tab.basicFilter;
  if (was === undefined || cleared.has(idOf(tab.properties?.sheetId))) {
    return [];
  }
  const { range, ...ofTable } = inOneForm(was);
  // A table's filter is given by the table alone: its range is the table's.
  const now: GoogleThing =
    filter.tableId === undefined && range !== undefined
      ? { ...ofTable, range }
      : ofTable;
  const whose = `the filter of tab ${idOf(tab.properties?.sheetId)}`;
  return lostFrom(now, inOneForm(filter)).map(
    (field) => [`${OF_FILTER}${field}`, whose] as const
  );
});

/** Refuses a batch whose charts or filters lose something else than the call says. */
export const keepsTheRest = Effect.fnUntraced(function* keepsTheRest(
  account: string | undefined,
  spreadsheet: string,
  requests: readonly Request[],
  resets: readonly string[] = []
) {
  const isChart = requests.some((each) => each.updateChartSpec !== undefined);
  const isFilter = requests.some((each) => each.setBasicFilter !== undefined);
  if (!isChart && !isFilter) {
    return;
  }
  const fields = [
    ...(isChart ? ["charts(chartId,spec)"] : []),
    ...(isFilter
      ? ["basicFilter", "properties(sheetId)", "tables(tableId)"]
      : []),
  ];
  const { sheets: there = [] } = yield* service
    .send({
      account,
      method: "GET",
      params: { spreadsheetId: spreadsheet },
      path: SPREADSHEET,
      query: { fields: `sheets(${fields.join(",")})`, includeGridData: false },
    })
    .pipe(service.as(Sheets));
  /** What is lost, and by which chart or on which tab. */
  const lost = new Map<string, Set<string>>();
  // A filter the batch takes off by name has nothing left to lose.
  const cleared = new Set<string>();
  for (const {
    clearBasicFilter,
    setBasicFilter,
    updateChartSpec,
  } of requests) {
    if (isThing(clearBasicFilter)) {
      cleared.add(idOf(clearBasicFilter.sheetId));
    }
    const losses = [
      ...(isThing(updateChartSpec)
        ? (yield* chartLosses(updateChartSpec, there)).map(
            (field) =>
              [field, `chart ${idOf(updateChartSpec.chartId)}`] as const
          )
        : []),
      ...(isThing(setBasicFilter)
        ? yield* filterLosses(setBasicFilter, there, cleared)
        : []),
    ];
    for (const [field, whose] of losses) {
      lost.set(field, new Set([...(lost.get(field) ?? []), whose]));
    }
  }
  const said = new Set(
    resets.filter((field) =>
      [OF_CHART, OF_FILTER].some((kind) => field.startsWith(kind))
    )
  );
  const unsaid = [...lost].filter(([field]) => !said.has(field));
  if (unsaid.length > 0) {
    const named = unsaid.map(
      ([field, whose]) => `${field} (${[...whose].join(", ")})`
    );
    return yield* refused(
      `the batch would take away ${named.join(", ")}: give them as google-sheets::spreadsheets::structure has them, or say them in resets`,
      409
    );
  }
  const wrong = [...said].filter((field) => !lost.has(field));
  if (wrong.length > 0) {
    return yield* refused(
      `resets names ${saidWrongly(wrong)} that no chart or filter of the batch loses`,
      409
    );
  }
});
