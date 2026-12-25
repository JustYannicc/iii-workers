// The readings of the last seven days, short: each account's longest limit, once an hour. Only for
// how fast a limit is used, never for what an account has now. Pure.
import * as Schema from "effect/Schema";

import type { CapacitySample } from "./capacity.ts";
import { present } from "./fields.ts";

const HOUR_MS = 3_600_000;
export const TRAIL_HOURS = 168;
/** The timer is a little late now and then: a reading this close to the hour is the next one. */
const NEARLY_MS = 5 * 60_000;

export const TrailPointSchema = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      index: Schema.String,
      kind: Schema.String,
      resetsAt: Schema.optionalKey(Schema.String),
      used: Schema.Finite,
    })
  ),
  at: Schema.Finite,
  /** Who was left out then: another one with the same subscription was read instead, or nobody. */
  out: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type TrailPoint = typeof TrailPointSchema.Type;

/** What a reading says of each account's longest limit, and who is left out of it. */
export const pointOf = ({ accounts, at }: CapacitySample): TrailPoint => ({
  accounts: accounts.flatMap(({ index, kind, out, quota }) =>
    quota?.long === undefined || out === true
      ? []
      : [
          {
            index,
            kind,
            used: quota.long.usedPercent,
            ...present({ resetsAt: quota.long.resetsAt }),
          },
        ]
  ),
  at,
  ...present({
    out: accounts.some(({ out }) => out === true)
      ? accounts.flatMap(({ index, out }) => (out === true ? [index] : []))
      : undefined,
  }),
});

/**
 * The trail with a reading more, or the same one while there is one of this hour or nobody was read.
 * The points furthest from the reading's time go first: a clock that was wrong for a moment, ahead or
 * behind, takes one hour with it and not the days before, and its own point is the next to go.
 */
export const trailWith = (
  trail: readonly TrailPoint[],
  sample: CapacitySample
): readonly TrailPoint[] => {
  const point = pointOf(sample);
  const { at } = point;
  if (
    point.accounts.length === 0 ||
    trail.some((each) => Math.abs(at - each.at) < HOUR_MS - NEARLY_MS)
  ) {
    return trail;
  }
  return [...trail, point]
    .toSorted((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))
    .slice(0, TRAIL_HOURS + 1)
    .toSorted((a, b) => a.at - b.at);
};
