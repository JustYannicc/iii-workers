// RFC 5545, 3.3.6: weeks and days move the calendar first. Only then does clock time elapse.
import { DateTime, Option } from "effect";

export interface IcsDuration {
  readonly days: number;
  readonly seconds: number;
}

const DURATION =
  /^(?<sign>[+-]?)P(?:(?<w>\d+)W)?(?:(?<d>\d+)D)?(?:T(?:(?<h>\d+)H)?(?:(?<m>\d+)M)?(?:(?<s>\d+)S)?)?$/u;

const count = (part: string | undefined) => Number(part ?? 0);

export const durationOf = (value: string): IcsDuration | undefined => {
  const parts = DURATION.exec(value)?.groups;
  if (parts === undefined) {
    return undefined;
  }
  const sign = parts.sign === "-" ? -1 : 1;
  return {
    days: sign * (count(parts.w) * 7 + count(parts.d)),
    seconds:
      sign * (count(parts.h) * 3600 + count(parts.m) * 60 + count(parts.s)),
  };
};

/** Keep the wall clock and zone. A repeated clock reading also needs its offset. */
const localTime = (at: DateTime.Zoned, timeZone: string) => {
  const local = DateTime.toDate(at).toISOString().replace(".000Z", "");
  const unique = DateTime.makeZoned(local, {
    adjustForTimeZone: true,
    disambiguation: "reject",
    timeZone,
  });
  return {
    dateTime: Option.isSome(unique)
      ? local
      : local + DateTime.zonedOffsetIso(at),
    timeZone,
  };
};

/** A date, a UTC moment or a local time whose zone is now known. */
export const withDuration = Option.liftThrowable(
  (start: Readonly<Record<string, string>>, { days, seconds }: IcsDuration) => {
    const { date, dateTime, timeZone } = start;
    // Compatible chooses the first occurrence or the offset before a gap (3.3.5).
    const from = DateTime.makeZonedUnsafe(date ?? dateTime ?? "", {
      adjustForTimeZone: true,
      disambiguation: "compatible",
      timeZone: timeZone ?? 0,
    });
    const to = DateTime.add(DateTime.add(from, { days }), { seconds });
    if (date !== undefined) {
      return { end: { date: DateTime.formatIsoDate(to) }, start };
    }
    if (timeZone === undefined) {
      return {
        end: { dateTime: DateTime.formatIso(to).replace(".000Z", "Z") },
        start,
      };
    }
    return { end: localTime(to, timeZone), start: localTime(from, timeZone) };
  }
);
