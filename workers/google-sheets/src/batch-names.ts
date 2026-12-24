// What a batch of Google's requests names of a spreadsheet: the tabs, named ranges, filter views and
// developer metadata it changes or deletes, and the tabs that lose cells with it.
import { Schema } from "effect";

import { tabDeleted, tabTaken } from "./contracts/requests.ts";
import type { GoogleRequest } from "./contracts/requests.ts";
import { idOf, isThing } from "./google-things.ts";

export type Request = typeof GoogleRequest.Type;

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

const isText = Schema.is(Schema.String);
/** The last words of a mask that let a tab have fewer rows or columns. */
const LINES = new Set(["*", "gridproperties", "rowcount", "columncount"]);
/** Whether a mask lets a tab's size change, not only what of it is frozen. */
const isResized = (fields: typeof Schema.Json.Type | undefined) =>
  isText(fields) &&
  fields
    .split(/[\s,()]+/u)
    .some((path) =>
      LINES.has(
        (path.split(".").at(-1) ?? "").replaceAll("_", "").toLowerCase()
      )
    );

const sheetIdOf = (value: typeof Schema.Json.Type) =>
  isThing(value) ? [idOf(value.sheetId)] : [];

/** The tabs whose rows or columns a batch deletes, or cuts off with a smaller grid. */
const cutTabs = (requests: readonly Request[]) => [
  ...held(requests, "deleteDimension", "range").flatMap(sheetIdOf),
  ...requests.flatMap(({ updateSheetProperties: body }) =>
    isThing(body) && isResized(body.fields)
      ? sheetIdOf(body.properties ?? {})
      : []
  ),
];

/** What a batch names of a spreadsheet. */
export const namedIn = (requests: readonly Request[]) => {
  const cut = cutTabs(requests);
  return {
    deletedTabs: requests.flatMap((request) => tabDeleted(request) ?? []),
    filters: held(requests, "updateDeveloperMetadata", "dataFilters").flat(),
    /** The named ranges and tables a filter view may be built on, once they are deleted. */
    goneNames: new Set(
      held(requests, "deleteNamedRange", "namedRangeId").map(idOf)
    ),
    goneTables: new Set(held(requests, "deleteTable", "tableId").map(idOf)),
    isRenamed: requests.some(
      (request) => request.updateSpreadsheetProperties !== undefined
    ),
    losesLines: cut.length > 0,
    /** The tabs that lose cells, whole rows and columns or some. */
    lessTabs: new Set([
      ...cut,
      ...["deleteRange", "deleteDuplicates"].flatMap((kind) =>
        held(requests, kind, "range").flatMap(sheetIdOf)
      ),
    ]),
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
  };
};
export type Names = ReturnType<typeof namedIn>;

/** Whether a batch may change a named range or a filter view, by its id or by what it is on. */
export const touches = (names: Names) => {
  const isLess = names.deletedTabs.length > 0 || names.lessTabs.size > 0;
  return {
    ranges: isLess || names.ranges.size > 0,
    views:
      isLess ||
      names.views.size + names.goneNames.size + names.goneTables.size > 0,
  };
};
