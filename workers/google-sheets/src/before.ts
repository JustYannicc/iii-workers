// What a batch changes that Google does not say the version history keeps, as it was: the spreadsheet's
// own settings, named ranges, filter views and developer metadata, each in Google's own form.
import { given } from "connect/service";
import { Effect, Schema } from "effect";

import { tabDeleted, tabTaken } from "./contracts/requests.ts";
import type { GoogleRequest } from "./contracts/requests.ts";
import { SheetProperties } from "./google-spreadsheet.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

type Request = typeof GoogleRequest.Type;
const Thing = Schema.Record(Schema.String, Schema.Json);
const isThing = Schema.is(Thing);
const Things = Schema.optionalKey(Schema.Array(Thing));

const Was = Schema.Struct({
  namedRanges: Things,
  properties: Thing,
  sheets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ filterViews: Things, properties: SheetProperties })
    )
  ),
});
const FIELDS =
  "namedRanges,properties(title,locale,timeZone,autoRecalc,iterativeCalculationSettings,spreadsheetTheme),sheets(filterViews,properties(sheetId,sheetType,title))";

/** The spreadsheet as it is before a change, with what goes back to Google in Google's own form. */
export const asItIs = (account: string | undefined, spreadsheet: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { spreadsheetId: spreadsheet },
      path: SPREADSHEET,
      query: { fields: FIELDS, includeGridData: false },
    })
    .pipe(service.as(Was));

/** The named ranges and filter views that go with some tabs. */
export const withTabs = (was: typeof Was.Type, tabs: readonly number[]) => ({
  filter_views: (was.sheets ?? []).flatMap(({ filterViews, properties }) =>
    tabs.includes(properties.sheetId ?? 0) ? (filterViews ?? []) : []
  ),
  named_ranges: (was.namedRanges ?? []).filter(
    ({ range }) =>
      isThing(range) && tabs.some((tab) => (range.sheetId ?? 0) === tab)
  ),
});

const Matched = Schema.Struct({
  matchedDeveloperMetadata: Schema.optionalKey(
    Schema.Array(Schema.Struct({ developerMetadata: Thing }))
  ),
});

/** An id as text: Google takes a number written as one too, and leaves out a 0. */
const isId = Schema.is(Schema.Union([Schema.String, Schema.Int]));
const idOf = (value: typeof Schema.Json.Type | undefined) =>
  isId(value) ? `${value}` : "0";

/** What a request of that kind holds under `field`, nothing where it has none. */
const held = (requests: readonly Request[], kind: string, field: string) =>
  requests.flatMap((request) => {
    const body = request[kind];
    const inside = isThing(body) ? body[field] : undefined;
    return inside === undefined ? [] : [inside];
  });

/** The ids that requests of two kinds name. */
const idsOf = (
  requests: readonly Request[],
  gone: readonly [kind: string, field: string],
  changed: readonly [kind: string, field: string],
  id: string
) =>
  new Set(
    [
      ...held(requests, ...gone),
      ...held(requests, ...changed).flatMap((each) =>
        isThing(each) ? [each[id]] : []
      ),
    ].map(idOf)
  );

/** The developer metadata the batch's own filters select, found by Google as it will find it. */
export const metadataNow = Effect.fnUntraced(function* metadataNow(
  account: string | undefined,
  spreadsheet: string,
  requests: readonly Request[]
) {
  const dataFilters = held(
    requests,
    "updateDeveloperMetadata",
    "dataFilters"
  ).flat();
  if (dataFilters.length === 0) {
    return;
  }
  const { matchedDeveloperMetadata = [] } = yield* service
    .send({
      account,
      body: { dataFilters },
      method: "POST",
      params: { spreadsheetId: spreadsheet },
      path: `${SPREADSHEET}/developerMetadata:search`,
    })
    .pipe(service.as(Matched));
  return matchedDeveloperMetadata.map((each) => each.developerMetadata);
});

/** What a batch names of a spreadsheet, and whether that is to be looked at first. */
export const namedIn = (requests: readonly Request[]) => {
  const ranges = idsOf(
    requests,
    ["deleteNamedRange", "namedRangeId"],
    ["updateNamedRange", "namedRange"],
    "namedRangeId"
  );
  const views = idsOf(
    requests,
    ["deleteFilterView", "filterId"],
    ["updateFilterView", "filter"],
    "filterViewId"
  );
  const isRenamed = requests.some(
    (request) => request.updateSpreadsheetProperties !== undefined
  );
  const taken = requests.flatMap((request) => tabTaken(request) ?? []);
  return {
    deleted: requests.flatMap((request) => tabDeleted(request) ?? []),
    isLookedAt: ranges.size + views.size + taken.length > 0 || isRenamed,
    isRenamed,
    ranges,
    taken,
    views,
  };
};

/** What the batch is about to change or delete, of the spreadsheet as it is. */
export const beforeOf = (
  was: typeof Was.Type,
  { deleted, isRenamed, ranges, views }: ReturnType<typeof namedIn>
) => {
  const gone = withTabs(was, deleted);
  const all = (was.sheets ?? []).flatMap((sheet) => sheet.filterViews ?? []);
  const isGone = deleted.length > 0;
  return given({
    filter_views:
      views.size > 0 || isGone
        ? all.filter(
            (view) =>
              gone.filter_views.includes(view) ||
              views.has(idOf(view.filterViewId))
          )
        : undefined,
    named_ranges:
      ranges.size > 0 || isGone
        ? (was.namedRanges ?? []).filter(
            (range) =>
              gone.named_ranges.includes(range) ||
              ranges.has(idOf(range.namedRangeId))
          )
        : undefined,
    properties: isRenamed ? was.properties : undefined,
  });
};
