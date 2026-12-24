// The named ranges and filter views that lose cells, or what they are built on, with a batch. Which do
// is Google's to say: they are held to how they are once the batch is done, which its answer brings
// along, since an earlier request of the same batch may move them first.
import { Schema } from "effect";

import { idOf, isThing, Thing } from "./google-things.ts";
import type { GoogleThing } from "./google-things.ts";

const Things = Schema.optionalKey(Schema.Array(Thing));
const After = Schema.Struct({
  namedRanges: Things,
  sheets: Schema.optionalKey(
    Schema.Array(Schema.Struct({ filterViews: Things }))
  ),
});
/** What the answer to a batch brings along for that. */
export const AFTER_FIELDS = "namedRanges,sheets(filterViews)";

type Side = typeof Schema.Json.Type | undefined;
const isIndex = Schema.is(Schema.Int);
/** How long a side is; one without an end has no length. Google leaves out a start of 0. */
const span = (from: Side, to: Side) =>
  isIndex(to) ? `${to - (isIndex(from) ? from : 0)}` : "open";
/** How many rows and columns a range has, wherever it is. */
const sizeOf = ({ range }: GoogleThing) =>
  isThing(range)
    ? `${span(range.startRowIndex, range.endRowIndex)} by ${span(range.startColumnIndex, range.endColumnIndex)}`
    : "none";
const isSame = (one: GoogleThing, other: GoogleThing) =>
  sizeOf(one) === sizeOf(other) &&
  idOf(one.namedRangeId) === idOf(other.namedRangeId) &&
  idOf(one.tableId) === idOf(other.tableId);

/** Whether something is still what it was among how they are `now`, by the field that is its id. */
const staysIn =
  (now: readonly GoogleThing[], id: string) => (was: GoogleThing) =>
    now.some((each) => idOf(each[id]) === idOf(was[id]) && isSame(each, was));

/** How to tell what is still as it was; undefined where Google did not say. */
export const stillAsItWas = (updated: typeof Schema.Json.Type | undefined) => {
  if (!Schema.is(After)(updated)) {
    return;
  }
  const { namedRanges = [], sheets = [] } = updated;
  const views = sheets.flatMap(({ filterViews = [] }) => filterViews);
  return {
    range: staysIn(namedRanges, "namedRangeId"),
    view: staysIn(views, "filterViewId"),
  };
};
