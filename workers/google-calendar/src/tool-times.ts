// Google's tool takes a wall clock when a zone is named. Its answer may be in
// the viewer's zone even when the calendar or the caller uses another one.
import type { GoogleEvent } from "./google.ts";
import { withSeconds, zoneParts } from "./time-math.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const two = (n: number) => String(n).padStart(2, "0");

const local = (time: string, zone: string) => {
  const at = Math.floor(Date.parse(time) / SECOND) * SECOND;
  const clock = zoneParts(zone, at);
  const fraction = /\.\d+/u.exec(time)?.[0] ?? "";
  const value = new Date(clock).toISOString().slice(0, 19) + fraction;
  return { at, clock, value };
};

/** A repeated wall clock would lose which of two instants the caller named. */
export const bound = (time: string, zone: string | undefined) => {
  if (zone === undefined) {
    return withSeconds(time);
  }
  const { at, clock, value } = local(time, zone);
  for (const near of [at - DAY, at + DAY]) {
    const other = clock - (zoneParts(zone, near) - near);
    if (other !== at && zoneParts(zone, other) === clock) {
      return;
    }
  }
  return value;
};

const displayed = (time: string, zone: string) => {
  const { at, clock, value } = local(time, zone);
  const offset = clock - at;
  if (offset === 0) {
    return `${value}Z`;
  }
  const hours = Math.floor(Math.abs(offset) / HOUR);
  const minutes = (Math.abs(offset) % HOUR) / MINUTE;
  return `${value + (offset < 0 ? "-" : "+") + two(hours)}:${two(minutes)}`;
};

export const inZone = (
  event: GoogleEvent,
  zone: string | undefined
): GoogleEvent => {
  const { start, end } = event;
  if (
    zone === undefined ||
    start?.dateTime === undefined ||
    end?.dateTime === undefined
  ) {
    return event;
  }
  return {
    ...event,
    start: { ...start, dateTime: displayed(start.dateTime, zone) },
    end: { ...end, dateTime: displayed(end.dateTime, zone) },
  };
};
