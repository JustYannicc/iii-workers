// When something is due, as a person reads it: the day and time in plain words first, then how it
// was written, since Todoist's `string` may be years old ("tomorrow at 9am") and says no day.
import { DateTime, Option } from "effect";

import { quoted } from "./approved.ts";
import type { Due } from "./shapes.ts";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** Todoist's three forms: a day, a time in the person's own zone, and one in UTC, with a Z. */
const FORMS =
  /^\d{4}-\d{2}-\d{2}(?<time>T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?<utc>Z)?)?$/u;

const two = (value: number) => String(value).padStart(2, "0");

const inWords = (
  { day, hour, minute, month, year }: DateTime.DateTime.PartsWithWeekday,
  timed: boolean
) =>
  `${day} ${MONTHS[month - 1] ?? month} ${year}${timed ? `, ${two(hour)}:${two(minute)}` : ""}`;

/** The day and time in plain words; a fixed time in its own zone, or in UTC when it names none. */
const plainly = ({ date, timezone }: typeof Due.Type): string => {
  const form = FORMS.exec(date);
  const { time, utc } = form?.groups ?? {};
  // A time without a Z is read as UTC only to take it apart: its day and hour stay as they are.
  const at = DateTime.make(
    time === undefined || utc !== undefined ? date : `${date}Z`
  );
  if (form === null || Option.isNone(at)) {
    return date;
  }
  if (utc === undefined) {
    return inWords(DateTime.toPartsUtc(at.value), time !== undefined);
  }
  const zone = timezone ?? "UTC";
  const zoned = DateTime.setZoneNamed(at.value, zone);
  return Option.isNone(zoned)
    ? `${inWords(DateTime.toPartsUtc(at.value), true)} UTC`
    : `${inWords(DateTime.toParts(zoned.value), true)} ${zone}`;
};

export const saysDue = (due: typeof Due.Type): string => {
  const written = due.string ?? "";
  return written === ""
    ? plainly(due)
    : `${plainly(due)}, written as ${quoted(written)}`;
};
