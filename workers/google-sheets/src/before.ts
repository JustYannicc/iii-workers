// What a batch changes that Google does not say the version history keeps, as it was: the spreadsheet's
// own settings, named ranges, filter views and developer metadata, each in Google's own form.
import { given, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import { namedIn, touches } from "./batch-names.ts";
import type { Names, Request } from "./batch-names.ts";
import { AFTER_FIELDS, stillAsItWas } from "./before-cells.ts";
import { metadataBefore, metadataWas } from "./before-metadata.ts";
import { SheetProperties } from "./google-spreadsheet.ts";
import type { BatchUpdateSpreadsheetResponse } from "./google-spreadsheet.ts";
import { idOf, isThing, Thing } from "./google-things.ts";
import type { GoogleThing } from "./google-things.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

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

/** Only what the batch touches: a spreadsheet's filter views alone may be too much for one answer. */
const fieldsFor = (names: Names) => {
  const { ranges, views } = touches(names);
  const ofTabs = [
    ...(views ? ["filterViews"] : []),
    "properties(sheetId,sheetType,title)",
  ];
  return [
    ...(ranges ? ["namedRanges"] : []),
    ...(names.isRenamed
      ? [
          "properties(title,locale,timeZone,autoRecalc,iterativeCalculationSettings,spreadsheetTheme)",
        ]
      : []),
    ...(names.tabs.length > 0 || views ? [`sheets(${ofTabs.join(",")})`] : []),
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

/** The tab a named range is on; none where it is on none any more. */
const tabOfRange = ({ range }: GoogleThing) =>
  isThing(range) ? idOf(range.sheetId) : "";

/** The named ranges and filter views where cells are deleted, or what they are built on. */
const changeable = (was: typeof Was.Type, names: Names) => ({
  ranges: (was.namedRanges ?? []).filter((range) =>
    names.lessTabs.has(tabOfRange(range))
  ),
  views: (was.sheets ?? []).flatMap(({ filterViews = [], properties }) =>
    filterViews.filter(
      (view) =>
        names.lessTabs.has(idOf(properties.sheetId)) ||
        names.goneNames.has(idOf(view.namedRangeId)) ||
        names.goneTables.has(idOf(view.tableId))
    )
  ),
});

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
  const mayChange = changeable(was, names);
  const isAny = mayChange.ranges.length + mayChange.views.length > 0;
  return {
    account,
    /** What the answer to the batch has to bring along, as a field mask. */
    along: isAny ? AFTER_FIELDS : undefined,
    mayChange,
    metadata: yield* metadataBefore(account, spreadsheet, names),
    names,
    spreadsheet,
    was,
  };
});

/** The batch is done, but nobody can read what Google said of it. */
const UNREAD =
  "Google's answer, larger than connect hands on: the batch is done, so do not send it again, but its replies are not here, nor what else it changed than is here";

/**
 * What the batch changed or deleted, as the look before it had it, once Google answered the batch;
 * without its answer, what the batch itself names.
 */
export const beforeOf = Effect.fnUntraced(function* beforeOf(
  look: Effect.Success<ReturnType<typeof lookBefore>>,
  answer: typeof BatchUpdateSpreadsheetResponse.Type | undefined
) {
  const { along, mayChange, names, was } = look;
  const { missing, ...metadata } = yield* metadataWas(
    look.account,
    look.spreadsheet,
    names,
    look.metadata,
    answer?.replies ?? []
  );
  const still =
    along === undefined ? undefined : stillAsItWas(answer?.updatedSpreadsheet);
  const unsaid = [
    ...(answer === undefined ? [UNREAD] : []),
    ...(missing ?? []),
    ...(answer !== undefined && along !== undefined && still === undefined
      ? [
          "which named ranges and filter views changed or moved with the deleted cells",
        ]
      : []),
  ];
  const changed = new Set([
    ...mayChange.ranges.filter((each) => still?.range(each) === false),
    ...mayChange.views.filter((each) => still?.view(each) === false),
  ]);
  const deleted = new Set(names.deletedTabs.map(String));
  const { ranges, views } = touches(names);
  return given({
    ...metadata,
    filter_views: views
      ? (was.sheets ?? []).flatMap(({ filterViews = [], properties }) =>
          filterViews.filter(
            (view) =>
              deleted.has(idOf(properties.sheetId)) ||
              names.views.has(idOf(view.filterViewId)) ||
              changed.has(view)
          )
        )
      : undefined,
    missing: unsaid.length === 0 ? undefined : unsaid.join("; "),
    named_ranges: ranges
      ? (was.namedRanges ?? []).filter(
          (range) =>
            names.ranges.has(idOf(range.namedRangeId)) ||
            deleted.has(tabOfRange(range)) ||
            changed.has(range)
        )
      : undefined,
    properties: names.isRenamed ? was.properties : undefined,
  });
});
