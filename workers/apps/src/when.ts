// When a schedule runs, in words, and its next time. It says nothing it is not sure of: a
// schedule none of the plain shapes fit "runs at set times", with its next one.
import { Cron, DateTime, Option, Result } from "effect";

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const WORKDAYS = "1,2,3,4,5";
const two = (value: number) => String(value).padStart(2, "0");
const sorted = (values: ReadonlySet<number>) =>
  [...values].toSorted((a, b) => a - b);

/** "a, b and c". */
const listed = (words: readonly string[]) =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

const every = (count: number, unit: string) =>
  count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`;

/** The step of values that start at zero and divide `size` evenly, such as 0, 15, 30, 45 of 60. */
const stepOf = (values: readonly number[], size: number) => {
  const step = size / values.length;
  return values.length > 0 &&
    values.every((value, index) => value === index * step)
    ? step
    : undefined;
};

/** A cron field's values, every value of it when it names none. */
const all = (values: ReadonlySet<number>, size: number) =>
  values.size === 0
    ? Array.from({ length: size }, (_, index) => index)
    : sorted(values);

/** An interval over the whole day, when the times are one. */
const interval = (cron: Cron.Cron): string | undefined => {
  const seconds = all(cron.seconds, 60);
  const minutes = all(cron.minutes, 60);
  const hours = all(cron.hours, 24);
  if (minutes.length === 60 && hours.length === 24) {
    const step = stepOf(seconds, 60);
    if (seconds.length === 1) {
      return every(1, "minute");
    }
    return step === undefined ? undefined : every(step, "second");
  }
  if (seconds.length !== 1) {
    return undefined;
  }
  if (hours.length === 24) {
    if (minutes.length === 1) {
      return minutes[0] === 0
        ? "Every hour"
        : `Every hour, at ${minutes[0]} past`;
    }
    const step = stepOf(minutes, 60);
    return step === undefined ? undefined : every(step, "minute");
  }
  const step = hours.length > 3 ? stepOf(hours, 24) : undefined;
  return step === undefined || minutes.length !== 1
    ? undefined
    : every(step, "hour");
};

/** The times of a day, when there are few enough to say. */
const timesOf = (cron: Cron.Cron) => {
  const hours = sorted(cron.hours);
  const minutes = sorted(cron.minutes);
  const few = hours.length * minutes.length;
  return few === 0 || few > 4 || cron.seconds.size > 1
    ? undefined
    : hours.flatMap((hour) =>
        minutes.map((minute) => `${two(hour)}:${two(minute)}`)
      );
};

const daysOf = (cron: Cron.Cron): string | undefined => {
  if (cron.months.size > 0) {
    return undefined;
  }
  if (cron.days.size > 0) {
    const [day] = sorted(cron.days);
    return cron.weekdays.size === 0 && cron.days.size === 1
      ? `On day ${day} of every month`
      : undefined;
  }
  const days = sorted(cron.weekdays);
  if (days.length === 0 || days.length === 7) {
    return "Every day";
  }
  return days.join(",") === WORKDAYS
    ? "Monday to Friday"
    : `Every ${listed(days.map((day) => DAYS[day] ?? ""))}`;
};

/** Whose clock the times are on: UTC, or a zone's city, such as Chicago time. */
const zoneOf = (cron: Cron.Cron) => {
  const zone = Option.match(cron.tz, {
    onNone: () => "UTC",
    onSome: DateTime.zoneToString,
  });
  const city = zone.split("/").at(-1)?.replaceAll("_", " ") ?? zone;
  return zone.includes("/") ? `${city} time` : zone;
};

/** When `cron` runs, in words. */
export const whenOf = (cron: Cron.Cron): string => {
  const days = daysOf(cron);
  const often = interval(cron);
  if (often !== undefined && days === "Every day") {
    return often;
  }
  const times = timesOf(cron);
  return days === undefined || times === undefined
    ? "At set times"
    : `${days} at ${listed(times)} (${zoneOf(cron)})`;
};

/** The Cron of an expression as iii's cron worker takes it: UTC unless a zone is named. */
export const parseCron = (
  expression: string,
  zone = "UTC"
): Cron.Cron | undefined => Result.getOrUndefined(Cron.parse(expression, zone));

/** The next time `cron` runs after `now`, or nothing when it never does again. */
export const nextOf = (cron: Cron.Cron, now: number): number | undefined => {
  try {
    return Cron.next(cron, now).getTime();
  } catch {
    return undefined;
  }
};
