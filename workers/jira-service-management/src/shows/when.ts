// When something holds, as short as it can be said whole: a moment, the hours of a day, a working
// week as `Mon–Fri 08:00–18:00`. A line that holds a whole rotation has no room for more.
import { textAt, whole } from "atlassian";
import type { Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { after, eachOf, hasOnly, isRecord } from "./parts.ts";

type Value = Schema.Json | undefined;

const MOMENT =
  /^(?<day>\d{4}-\d{2}-\d{2})T(?<time>\d{2}:\d{2})(?::(?<seconds>\d{2}))?(?:\.0+)?(?<zone>Z|[+-]\d{2}:\d{2})$/u;

/** `2027-01-04 08:00Z`; whatever is not a moment of the calendar stands as it was given. */
export const moment = (text: string) => {
  const { day, seconds = "00", time, zone } = MOMENT.exec(text)?.groups ?? {};
  const at = `${day}T${time}:${seconds}`;
  const there = Date.parse(`${at}Z`);
  return Number.isNaN(there) ||
    Number.isNaN(Date.parse(text)) ||
    !new Date(there).toISOString().startsWith(at)
    ? whole(text)
    : `${day} ${time}${seconds === "00" ? "" : `:${seconds}`}${zone}`;
};

const HALF_HOUR =
  /T\d{2}:(?:00|30)(?::00(?:\.0+)?)?(?:Z|[+-]\d{2}:?(?:00|30))$/u;
/** Whether Atlassian takes a rotation's date as it is; it moves another to the nearest half hour. */
export const isOnTheHalfHour = (date: string) => HALF_HOUR.test(date);

/** A moment in a field of its own. */
export const onDate =
  (label: string): Show =>
  (value) => {
    if (value === null) {
      return `${label} none`;
    }
    return Predicate.isString(value) ? `${label} ${moment(value)}` : undefined;
  };

const HOURS = ["endHour", "endMin", "startHour", "startMin"];
const DAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
const SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const two = (value: Schema.JsonObject, name: string) =>
  (textAt(value, name) ?? "").padStart(2, "0");
const clock = (value: Schema.JsonObject, when: "end" | "start") =>
  `${two(value, `${when}Hour`)}:${two(value, `${when}Min`)}`;
const isHour = (value: Value) =>
  Predicate.isNumber(value) && Number.isInteger(value);

const hasHours = (value: Value, more: readonly string[]) =>
  isRecord(value) &&
  hasOnly(value, [...HOURS, ...more]) &&
  HOURS.every((name) => isHour(value[name]));

/** `09:00–17:00`. */
const hours = (value: Value) =>
  isRecord(value) && hasHours(value, [])
    ? `${clock(value, "start")}–${clock(value, "end")}`
    : undefined;

interface Stretch {
  /** The day it begins, 0 for Monday. */
  readonly day: number;
  /** What it says after the days it begins on; the same for those that differ in the day alone. */
  readonly says: string;
}

/** One stretch of a week. One over days is told from the same hours on each of them. */
const stretch = (value: Schema.Json): Stretch | undefined => {
  if (!isRecord(value) || !hasHours(value, ["endDay", "startDay"])) {
    return;
  }
  const day = DAYS.indexOf(textAt(value, "startDay") ?? "");
  const last = DAYS.indexOf(textAt(value, "endDay") ?? "");
  if (day === -1 || last === -1) {
    return;
  }
  const [start, end] = [clock(value, "start"), clock(value, "end")];
  if (day === last) {
    return start < end
      ? { day, says: `${start}–${end}` }
      : { day, says: `${start} until the next ${SHORT[last]} ${end}` };
  }
  return (day + 1) % DAYS.length === last
    ? { day, says: `${start}–${end} the next day` }
    : { day, says: `${start} until ${SHORT[last]} ${end} without a break` };
};

/** Days as they are written: `Mon–Wed, Fri`. */
const daysOf = (days: readonly number[]) =>
  days
    .flatMap((day, at_) => {
      const [before, next] = [days[at_ - 1], days[at_ + 1]];
      const isIn = before === day - 1 && next === day + 1;
      return isIn ? [] : [`${before === day - 1 ? "–" : ", "}${SHORT[day]}`];
    })
    .join("")
    .slice(2);

/** The stretches of a week, those of the same hours together. */
const week = (value: Value) => {
  const each: Stretch[] = [];
  const said = eachOf(value, (one) => {
    const found = stretch(one);
    each.push(...(found === undefined ? [] : [found]));
    return found?.says;
  });
  return said === undefined || said.length === 0
    ? undefined
    : [...new Set(said)]
        .map((says) => {
          const days = each.flatMap((one) =>
            one.says === says ? [one.day] : []
          );
          return `${daysOf([...new Set(days)].toSorted((a, b) => a - b))} ${says}`;
        })
        .join(" and ");
};

/** The hours something holds in, by day or by week; the only two kinds Atlassian names. */
export const onlyIn: Show = (value) => {
  if (value === null) {
    return "at all hours";
  }
  if (!isRecord(value)) {
    return;
  }
  if (value.type === "time-of-day" && hasOnly(value, ["restriction", "type"])) {
    return after("only ", hours(value.restriction));
  }
  return value.type === "weekday-and-time-of-day" &&
    hasOnly(value, ["restrictions", "type"])
    ? after("only ", week(value.restrictions))
    : undefined;
};
