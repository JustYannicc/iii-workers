// Effect `Cron` to the expression iii's cron worker observes (6 fields, seconds first, UTC), and
// fixed intervals to cron. A Cron iii cannot express exactly becomes a wider UTC expression plus a guard.
import {
  Cron,
  DateTime,
  Duration,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect";

/** How a Cron is observed on iii. */
export interface Conversion {
  /** What the job observes on `cron::on-tick`. */
  readonly expression: string;
  /** `false` when `expression` fires on more times than the Cron; runs are then checked with `isFire`. */
  readonly exact: boolean;
  /** Why the conversion is not exact. */
  readonly reason?: string;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const UTC = DateTime.zoneMakeNamedUnsafe("UTC");

const field = (
  values: ReadonlySet<number>,
  name: (value: number) => string = String
): string =>
  values.size === 0
    ? "*"
    : [...values]
        .toSorted((a, b) => a - b)
        .map(name)
        .join(",");

// `and` is on every Cron at runtime but internal in its type.
const daysAnded = (cron: Cron.Cron): boolean =>
  Predicate.hasProperty(cron, "and") && cron.and === true;

/**
 * The Cron to run: a string is parsed as UTC, and a Cron without a zone runs in UTC, as iii does
 * (Effect would read it in the host's zone, which differs from host to host).
 */
export const resolveCron = (cron: Cron.Cron | string): Cron.Cron => {
  if (typeof cron === "string") {
    return Cron.parseUnsafe(cron, UTC);
  }
  if (Option.isSome(cron.tz)) {
    return cron;
  }
  return Cron.make({
    and: daysAnded(cron),
    days: cron.days,
    hours: cron.hours,
    minutes: cron.minutes,
    months: cron.months,
    onDstOverlap: cron.onDstOverlap,
    seconds: cron.seconds,
    tz: UTC,
    weekdays: cron.weekdays,
  });
};

const OFFSET = /GMT(?<sign>[+-])(?<hours>\d\d):(?<minutes>\d\d)/u;

/** The zone's UTC offsets in minutes over the next two years, sampled mid-month. */
const offsetsOf = (
  zone: DateTime.TimeZone,
  from: Date
): ReadonlySet<number> => {
  if (zone._tag === "Offset") {
    return new Set([Math.round(zone.offset / 60_000)]);
  }
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone.id,
    timeZoneName: "longOffset",
  });
  const offsets = new Set<number>();
  for (let month = 0; month < 24; month += 1) {
    const at = new Date(
      Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + month, 15)
    );
    const name = format
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value;
    const groups = OFFSET.exec(name ?? "")?.groups;
    offsets.add(
      groups === undefined
        ? 0
        : (groups.sign === "-" ? -1 : 1) *
            (Number(groups.hours) * 60 + Number(groups.minutes))
    );
  }
  return offsets;
};

const range = (size: number) => [...Array.from({ length: size }).keys()];

// A field holding every value is written `*`, which `field` does for an empty set.
const everyAsEmpty = (values: ReadonlySet<number>, size: number) =>
  values.size === size ? new Set<number>() : values;

/** Every UTC hour and minute the Cron's local hours and minutes fall on under any of the offsets. */
const utcSuperset = (cron: Cron.Cron, offsets: ReadonlySet<number>): string => {
  const minutes = cron.minutes.size === 0 ? range(60) : [...cron.minutes];
  const hours = cron.hours.size === 0 ? range(24) : [...cron.hours];
  const utcMinutes = new Set<number>();
  const utcHours = new Set<number>();
  for (const offset of offsets) {
    for (const hour of hours) {
      for (const minute of minutes) {
        const utc = (((hour * 60 + minute - offset) % 1440) + 1440) % 1440;
        utcHours.add(Math.floor(utc / 60));
        utcMinutes.add(utc % 60);
      }
    }
  }
  return [
    field(cron.seconds),
    field(everyAsEmpty(utcMinutes, 60)),
    field(everyAsEmpty(utcHours, 24)),
    "*",
    "*",
    "*",
  ].join(" ");
};

/**
 * The iii expression for a Cron (resolved with `resolveCron`). Exact when the Cron is in UTC and
 * does not restrict both day-of-month and weekday; otherwise a UTC superset (any day, every local
 * hour and minute under each of the zone's offsets) whose extra ticks `isFire` rejects.
 */
export const toIIIExpression = (
  cron: Cron.Cron,
  now: Date = new Date()
): Conversion => {
  const zone = Option.getOrElse(cron.tz, () => UTC);
  const offsets = offsetsOf(zone, now);
  // Effect ORs a restricted day-of-month with a restricted weekday unless one starts with `*`;
  // how the cron worker's Rust crate combines them is not verified, so neither form is trusted.
  const bothDays = cron.days.size > 0 && cron.weekdays.size > 0;
  const utc = offsets.size === 1 && offsets.has(0);
  if (utc && !bothDays) {
    const expression = [
      field(cron.seconds),
      field(cron.minutes),
      field(cron.hours),
      field(cron.days),
      field(cron.months),
      // Names, because the crate counts Sunday as 1 where Effect counts it as 0.
      field(cron.weekdays, (day) => WEEKDAYS[day % 7] ?? "Sun"),
    ].join(" ");
    return { exact: true, expression };
  }
  const reason = bothDays
    ? `day-of-month ${daysAnded(cron) ? "and" : "or"} weekday`
    : `zone ${DateTime.zoneToString(zone)}`;
  return { exact: false, expression: utcSuperset(cron, offsets), reason };
};

/**
 * Whether Effect itself fires at `at`, a tick of the superset: Effect's next fire after the
 * superset's previous tick. `Cron.next` applies the zone, the DST gap shift and the overlap policy,
 * which a plain `Cron.match` gets wrong on DST days. Inside a gap that ends off the hour (Lord Howe,
 * Chatham) or a skipped date (Apia, 2011), Effect's own `next` depends on where it starts, so a job
 * due in or just after the gap can differ from `Cron.sequence` there by a fire or two, either way.
 */
export const isFire = (
  cron: Cron.Cron,
  superset: Cron.Cron,
  at: Date
): boolean =>
  Cron.next(cron, Cron.prev(superset, at)).getTime() === at.getTime();

/** A fixed interval that cron cannot repeat evenly. */
export class IntervalNotExpressible extends Schema.TaggedError<IntervalNotExpressible>()(
  "IntervalNotExpressible",
  { interval: Schema.String, reason: Schema.String }
) {}

const DAY = 86_400;

/**
 * "Every N" as a cron expression, when N divides a minute, an hour or a day into whole seconds,
 * minutes or hours: 5 s is `*\/5 * * * * *`, 5 min is `0 *\/5 * * * *`. Cron restarts its count each
 * minute, hour and day, so 90 s or 7 h would come at uneven gaps; those fail with the reason.
 */
export const cronForInterval = (
  interval: Duration.Input
): Result.Result<string, IntervalNotExpressible> => {
  const duration = Duration.fromInputUnsafe(interval);
  const seconds = Duration.toSeconds(duration);
  const fail = (reason: string) =>
    Result.fail(
      new IntervalNotExpressible({
        interval: Duration.format(duration),
        reason,
      })
    );
  if (!Number.isInteger(seconds) || seconds < 1) {
    return fail("cron counts whole seconds, at least one");
  }
  if (seconds < 60) {
    return 60 % seconds === 0
      ? Result.succeed(`*/${seconds} * * * * *`)
      : fail(`${seconds} s does not divide a minute`);
  }
  if (seconds < 3600) {
    if (seconds % 60 !== 0) {
      return fail("more than a minute, and not whole minutes");
    }
    return 60 % (seconds / 60) === 0
      ? Result.succeed(`0 */${seconds / 60} * * * *`)
      : fail(`${seconds / 60} min does not divide an hour`);
  }
  if (seconds === DAY) {
    return Result.succeed("0 0 0 * * *");
  }
  if (seconds < DAY) {
    if (seconds % 3600 !== 0) {
      return fail("more than an hour, and not whole hours");
    }
    return 24 % (seconds / 3600) === 0
      ? Result.succeed(`0 0 */${seconds / 3600} * * *`)
      : fail(`${seconds / 3600} h does not divide a day`);
  }
  return fail(
    "longer than a day: days in a month do not divide evenly; use a calendar Cron"
  );
};

const zoneOf = (cron: Cron.Cron) =>
  Option.match(cron.tz, {
    onNone: () => "UTC",
    onSome: DateTime.zoneToString,
  });

/** A job's description with its Cron after it, as every job's function has it; `declaredCron` reads it. */
export const withCron = (
  description: string,
  cron: Cron.Cron,
  observed: string
): string =>
  `${description} (cron ${Cron.format(cron, { includeSeconds: true })} ${zoneOf(cron)}; observes ${observed} UTC)`;

const DECLARED =
  /^(?<said>[\s\S]*) \(cron (?<expression>[^;()]+) (?<zone>\S+); observes [^()]+ UTC\)$/u;

/**
 * The Cron a job's function description names, and the description without it. What the job
 * observes can fire more often than its Cron (a time in a zone with daylight saving), so a page
 * that says when a job runs reads it here. Undefined for any other description.
 */
export const declaredCron = (
  description: string
): { readonly cron: Cron.Cron; readonly said: string } | undefined => {
  const { expression, said, zone } = DECLARED.exec(description)?.groups ?? {};
  if (expression === undefined || said === undefined || zone === undefined) {
    return undefined;
  }
  const cron = Result.getOrUndefined(Cron.parse(expression, zone));
  return cron === undefined ? undefined : { cron, said };
};
