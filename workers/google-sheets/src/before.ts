// What a batch changes that Google does not say the version history keeps, as it was: the spreadsheet's
// own settings, named ranges, filter views and developer metadata, each in Google's own form.
import { given } from "connect/service";
import { Effect, Schema } from "effect";

import type { GoogleRequest } from "./contracts/requests.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

type Request = typeof GoogleRequest.Type;
const Thing = Schema.Record(Schema.String, Schema.Json);
type GoogleThing = typeof Thing.Type;
const isThing = Schema.is(Thing);
const Things = Schema.optionalKey(Schema.Array(Thing));

const Was = Schema.Struct({
  namedRanges: Things,
  properties: Thing,
  sheets: Schema.optionalKey(
    Schema.Array(Schema.Struct({ filterViews: Things }))
  ),
});
const FIELDS =
  "namedRanges,properties(title,locale,timeZone,autoRecalc,iterativeCalculationSettings,spreadsheetTheme),sheets(filterViews)";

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

const named = (
  things: readonly GoogleThing[],
  id: string,
  ids: ReadonlySet<string>
) => things.filter((each) => ids.has(idOf(each[id])));

/** The developer metadata the batch's own filters select, found by Google as it will find it. */
const metadataNow = Effect.fnUntraced(function* metadataNow(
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

/** What the batch is about to change or delete, read once before it; nothing is asked for nothing. */
export const beforeBatch = Effect.fnUntraced(function* beforeBatch(
  account: string | undefined,
  spreadsheet: string,
  requests: readonly Request[]
) {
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
  const developer_metadata = yield* metadataNow(account, spreadsheet, requests);
  if (ranges.size + views.size === 0 && !isRenamed) {
    return given({ developer_metadata });
  }
  const was = yield* service
    .send({
      account,
      method: "GET",
      params: { spreadsheetId: spreadsheet },
      path: SPREADSHEET,
      query: { fields: FIELDS },
    })
    .pipe(service.as(Was));
  return given({
    developer_metadata,
    filter_views:
      views.size === 0
        ? undefined
        : named(
            (was.sheets ?? []).flatMap((sheet) => sheet.filterViews ?? []),
            "filterViewId",
            views
          ),
    named_ranges:
      ranges.size === 0
        ? undefined
        : named(was.namedRanges ?? [], "namedRangeId", ranges),
    properties: isRenamed ? was.properties : undefined,
  });
});
