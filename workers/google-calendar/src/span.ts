// Times as a person reads them: a day, a clock with its offset, and from when to when.
const TIME =
  /^(?<day>\d{4}-\d{2}-\d{2})(?:T(?<clock>\d{2}:\d{2})(?<seconds>:\d{2}(?:\.\d+)?)?(?<offset>Z|[+-]\d{2}:\d{2})?)?$/u;

/** An offset as people say it: `UTC-6`, `UTC+5:30`. */
const zoneOf = (offset: string) => {
  const { hours = "", minutes = "00" } =
    /^(?<hours>[+-]\d{2}):(?<minutes>\d{2})$/u.exec(offset)?.groups ?? {};
  const said = `${hours.replace(/0(?=\d)/u, "")}${minutes === "00" ? "" : `:${minutes}`}`;
  return ` UTC${/[1-9]/u.test(said) ? said : ""}`;
};

/** A time's day, its clock, with the seconds when they say anything, and its offset. */
const partsOf = (time: string) => {
  const { clock, day = time, offset, seconds } = TIME.exec(time)?.groups ?? {};
  const isWholeMinute =
    seconds === undefined || /^:00(?:\.0+)?$/u.test(seconds);
  return {
    clock:
      clock === undefined
        ? undefined
        : `${clock}${isWholeMinute ? "" : seconds}`,
    day,
    offset: offset === undefined ? undefined : zoneOf(offset),
  };
};

/** One moment: `2026-12-09 10:00 UTC+1`, or a day alone. */
export const moment = (time: string) => {
  const { clock, day, offset = "" } = partsOf(time);
  return clock === undefined ? day : `${day} ${clock}${offset}`;
};

const dayBefore = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);

export interface Span {
  readonly end: string;
  readonly start: string;
  readonly time_zone?: string | undefined;
}

/** The zone a call gives, which the event then has, whatever its times say. */
export const inZone = (time_zone: string | undefined) =>
  time_zone === undefined ? "" : ` (${time_zone})`;

/** From when to when: whole days by their last day, which Google's end is the day after. */
export const spanOf = ({ end, start, time_zone }: Span) => {
  const [from, to] = [partsOf(start), partsOf(end)];
  if (from.clock === undefined) {
    const last = to.day > from.day ? dayBefore(to.day) : to.day;
    return `${last === from.day ? `all day ${from.day}` : `${from.day} through ${last}`}${inZone(time_zone)}`;
  }
  // An offset both share is said once.
  const first =
    from.offset === to.offset ? `${from.day} ${from.clock}` : moment(start);
  const until =
    from.day === to.day ? `${to.clock}${to.offset ?? ""}` : moment(end);
  return `${first} to ${until}${inZone(time_zone)}`;
};
