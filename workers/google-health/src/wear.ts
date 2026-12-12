// Wear time from minute-level steps. A Fitbit or Pixel Watch on the wrist writes a point for
// every minute it is worn: a worn minute without a step comes with no `count`, an off-wrist minute
// does not come at all. So the minutes present on a day are the minutes the device was worn.
//
// Only a one-minute point a wearable measured counts: a phone writes no point for a still minute
// and is not worn, and a step count entered by hand says nothing about the wrist. Only days a
// pass read whole get a wear time: a day read in part would undercount.
import type { DailyRecord, Origin } from "health/contracts";

import {
  isInstant,
  objectAt,
  originOf,
  payloadOf,
  sourceOf,
  textAt,
} from "./points.ts";
import type { Building, Point } from "./points.ts";
import { dayOfPoint } from "./records.ts";

/** The data type wear time is counted from. */
export const WORN_FROM = "steps";

/** The most wear-time records one day's steps hand in: devices worn that day, with room. */
export const MOST_WORN = 200;

/** Worn minutes per day and device, gathered over the pages of one day's steps. */
interface WornDay {
  readonly date: string;
  readonly origin?: Origin;
  readonly minutes: Set<string>;
}

export type Worn = Map<string, WornDay>;

const MINUTE = 60_000;

/** The minute a point covers, when it is a wearable's one-minute point; undefined otherwise. */
const wornMinuteOf = (point: Point): string | undefined => {
  const { platform, recording } = sourceOf(point);
  if (platform !== "FITBIT" || recording === "MANUAL") {
    return undefined;
  }
  const interval = objectAt(payloadOf(point, WORN_FROM), "interval");
  const start = textAt(interval, "startTime");
  const end = textAt(interval, "endTime");
  if (
    start === undefined ||
    end === undefined ||
    !isInstant(start) ||
    !isInstant(end)
  ) {
    return undefined;
  }
  return Date.parse(end) - Date.parse(start) === MINUTE ? start : undefined;
};

const wornDay = (date: string, origin: Origin | undefined) => {
  const day: Building<WornDay> = { date, minutes: new Set<string>() };
  if (origin !== undefined) {
    day.origin = origin;
  }
  return day;
};

/** Note the worn minutes among a page's steps points. */
export const noteWorn = (worn: Worn, points: readonly Point[]) => {
  for (const point of points) {
    const minute = wornMinuteOf(point);
    const date = dayOfPoint(point, WORN_FROM);
    if (minute !== undefined && date !== undefined) {
      const origin = originOf(point);
      const key = `${date}|${origin?.app ?? ""}|${origin?.device ?? ""}`;
      const at = worn.get(key) ?? wornDay(date, origin);
      // A set, so a page read again after a refused token counts once.
      at.minutes.add(String(Date.parse(minute)));
      worn.set(key, at);
    }
  }
};

/**
 * One `wear_time` daily record per day and device: the minutes it was worn. Past MOST_WORN pairs
 * (more devices than anyone wears in a day) the rest are left out rather than overflow
 * the answer.
 */
export const wearOf = (worn: Worn): DailyRecord[] =>
  [...worn.values()].slice(0, MOST_WORN).map(({ date, minutes, origin }) => {
    const record: Building<DailyRecord> = {
      date,
      kind: "wear_time",
      type: "daily",
      value: minutes.size,
    };
    if (origin !== undefined) {
      record.origin = origin;
    }
    return record;
  });
