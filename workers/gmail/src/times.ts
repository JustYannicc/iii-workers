// A time as a call gives it: strict ISO 8601 with its offset, and as the person reads it. A time
// zone's name or a word beside the time would be the caller's own text in the line.

const WRITTEN =
  /^(?<day>\d{4}-\d{2}-\d{2})T(?<clock>\d{2}:\d{2})(?::(?<seconds>\d{2})(?:\.\d{1,9})?)?(?<offset>Z|[+-]\d{2}:\d{2})$/u;

const MINUTE = 60_000;
/** The furthest any place on Earth is from UTC. */
const MOST_OFFSET = 14 * 60;

const minutesOf = (offset: string) => {
  if (offset === "Z") {
    return 0;
  }
  const [hours = 0, minutes = 0] = offset.slice(1).split(":").map(Number);
  return minutes > 59
    ? Number.NaN
    : (hours * 60 + minutes) * (offset.startsWith("-") ? -1 : 1);
};

const DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
  weekday: "short",
  year: "numeric",
});

export interface Moment {
  /** As an ISO time in UTC. */
  readonly iso: string;
  /** With its offset as given: `Sat 26 Dec 2026, 08:00 +01:00`. */
  readonly said: string;
  /** The same without the day of the week, for a line with little room. */
  readonly short: string;
}

/** The moment a text names; null when it is not strictly one, such as 31 February. */
export const momentOf = (text: string): Moment | null => {
  const { clock, day, offset, seconds } = WRITTEN.exec(text)?.groups ?? {};
  if (clock === undefined || day === undefined || offset === undefined) {
    return null;
  }
  const at = Date.parse(text);
  const minutes = minutesOf(offset);
  if (Number.isNaN(at) || !(Math.abs(minutes) <= MOST_OFFSET)) {
    return null;
  }
  // What the clock shows there: another day than the one written means there is no such day.
  const there = new Date(at + minutes * MINUTE);
  if (!there.toISOString().startsWith(`${day}T${clock}`)) {
    return null;
  }
  const date = DAY.format(there).replaceAll(",", "");
  const exact = seconds === undefined || seconds === "00" ? "" : `:${seconds}`;
  const time = `${clock}${exact} ${offset === "Z" ? "UTC" : offset}`;
  return {
    iso: new Date(at).toISOString(),
    said: `${date}, ${time}`,
    short: `${date.replace(/^\p{L}+ /u, "")} ${time}`,
  };
};
