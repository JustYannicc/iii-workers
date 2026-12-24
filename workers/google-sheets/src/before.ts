// What a batch changes that Google does not say the version history keeps, as it was: the spreadsheet's
// own settings, named ranges, filter views and developer metadata, each in Google's own form.
import { given, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import { metadataBefore, metadataWas } from "./before-metadata.ts";
import { tabDeleted, tabTaken } from "./contracts/requests.ts";
import type { GoogleRequest } from "./contracts/requests.ts";
import { SheetProperties } from "./google-spreadsheet.ts";
import { idOf, isThing, Thing } from "./google-things.ts";
import type { GoogleThing } from "./google-things.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

type Request = typeof GoogleRequest.Type;
const Things = Schema.optionalKey(Schema.Array(Thing));

const Was = Schema.Struct({
  namedRanges: Things,
  properties: Schema.optionalKey(Thing),
  sheets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ filterViews: Things, properties: SheetProperties })
    )
  ),
});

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

/** What a batch names of a spreadsheet. */
const namedIn = (requests: readonly Request[]) => ({
  deletedTabs: requests.flatMap((request) => tabDeleted(request) ?? []),
  filters: held(requests, "updateDeveloperMetadata", "dataFilters").flat(),
  isRenamed: requests.some(
    (request) => request.updateSpreadsheetProperties !== undefined
  ),
  losesLines: requests.some((request) => request.deleteDimension !== undefined),
  ranges: idsOf(
    requests,
    ["deleteNamedRange", "namedRangeId"],
    ["updateNamedRange", "namedRange"],
    "namedRangeId"
  ),
  tabs: requests.flatMap((request) => tabTaken(request) ?? []),
  views: idsOf(
    requests,
    ["deleteFilterView", "filterId"],
    ["updateFilterView", "filter"],
    "filterViewId"
  ),
});
type Names = ReturnType<typeof namedIn>;

/** Only what the batch touches: a spreadsheet's filter views alone may be too much for one answer. */
const fieldsFor = ({ deletedTabs, isRenamed, ranges, tabs, views }: Names) => {
  const isLess = deletedTabs.length > 0;
  const ofTabs = [
    ...(isLess || views.size > 0 ? ["filterViews"] : []),
    "properties(sheetId,sheetType,title)",
  ];
  return [
    ...(isLess || ranges.size > 0 ? ["namedRanges"] : []),
    ...(isRenamed
      ? [
          "properties(title,locale,timeZone,autoRecalc,iterativeCalculationSettings,spreadsheetTheme)",
        ]
      : []),
    ...(tabs.length > 0 || views.size > 0
      ? [`sheets(${ofTabs.join(",")})`]
      : []),
  ].join(",");
};

/**
 * Refuses when one of these tabs is a connected database's: it takes the connection along when it
 * goes, and whether the version history brings that back is not known.
 */
export const withoutDatabase = (
  sheets: readonly { readonly properties: SheetProperties }[],
  sheetIds: readonly number[]
) =>
  sheets.some(
    ({ properties: { sheetId = 0, sheetType = "GRID" } }) =>
      sheetIds.includes(sheetId) &&
      sheetType !== "GRID" &&
      sheetType !== "OBJECT"
  )
    ? Effect.fail(
        new ServiceRefused({
          reason:
            "the tab is a connected database's, whose connection a person set up, and nothing was changed: change that tab in Google Sheets",
          service: service.service.name,
          status: 403,
        })
      )
    : Effect.void;

/** The look at a spreadsheet before a batch; nothing is asked for a batch that touches none of it. */
export const lookBefore = Effect.fnUntraced(function* lookBefore(
  account: string | undefined,
  spreadsheet: string,
  requests: readonly Request[]
) {
  const names = namedIn(requests);
  const fields = fieldsFor(names);
  const was: typeof Was.Type =
    fields === ""
      ? {}
      : yield* service
          .send({
            account,
            method: "GET",
            params: { spreadsheetId: spreadsheet },
            path: SPREADSHEET,
            query: { fields, includeGridData: false },
          })
          .pipe(service.as(Was));
  yield* withoutDatabase(was.sheets ?? [], names.tabs);
  return {
    account,
    metadata: yield* metadataBefore(account, spreadsheet, names),
    names,
    spreadsheet,
    was,
  };
});

const isOn = (
  tabs: readonly number[],
  sheetId: typeof Schema.Json.Type | undefined
) => tabs.some((tab) => tab === (sheetId ?? 0));

/** What the batch changed or deleted, as the look before it had it, once Google answered the batch. */
export const beforeOf = Effect.fnUntraced(function* beforeOf(
  look: Effect.Success<ReturnType<typeof lookBefore>>,
  replies: readonly GoogleThing[]
) {
  const { names, was } = look;
  const { deletedTabs, isRenamed, ranges, views } = names;
  const isLess = deletedTabs.length > 0;
  const metadata = yield* metadataWas(
    look.account,
    look.spreadsheet,
    names,
    look.metadata,
    replies
  );
  return given({
    ...metadata,
    filter_views:
      isLess || views.size > 0
        ? (was.sheets ?? []).flatMap(({ filterViews = [], properties }) =>
            isOn(deletedTabs, properties.sheetId)
              ? filterViews
              : filterViews.filter((view) => views.has(idOf(view.filterViewId)))
          )
        : undefined,
    named_ranges:
      isLess || ranges.size > 0
        ? (was.namedRanges ?? []).filter(
            ({ namedRangeId, range }) =>
              ranges.has(idOf(namedRangeId)) ||
              (isThing(range) && isOn(deletedTabs, range.sheetId))
          )
        : undefined,
    properties: isRenamed ? was.properties : undefined,
  });
});
