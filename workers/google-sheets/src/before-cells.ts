// The named ranges and filter views that a batch changes or moves where it deletes cells, or what they
// are built on. Nothing here judges what that cost them: whatever is not exactly the same once the
// batch is done, which Google's answer brings along, is handed back as it was.
import { isDeepStrictEqual } from "node:util";

import { Schema } from "effect";

import { idOf, Thing } from "./google-things.ts";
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

/** Whether something is still exactly what it was among how they are `now`, by its id. */
const staysIn =
  (now: readonly GoogleThing[], id: string) => (was: GoogleThing) =>
    now.some(
      (each) => idOf(each[id]) === idOf(was[id]) && isDeepStrictEqual(each, was)
    );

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
