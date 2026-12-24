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
  readonly end_time_zone?: Zone;
  readonly start: string;
  readonly time_zone?: Zone;
}

/** A zone as a call gives it: null takes away the one the event has. */
export type Zone = string | null | undefined;

/** Whether it names a zone, rather than none or nothing. */
export const isNamed = (zone: Zone): zone is string =>
  zone !== undefined && zone !== null;

const called = (zone: string | null) => zone ?? "no time zone";

/** The zones a call gives, which the event then has, whatever its times say. */
export const inZone = (time_zone: Zone, end_time_zone?: Zone) => {
  if (time_zone === undefined && end_time_zone === undefined) {
    return "";
  }
  if (end_time_zone === undefined || end_time_zone === time_zone) {
    return ` (${called(time_zone ?? null)})`;
  }
  return time_zone === undefined
    ? ` (its end in ${called(end_time_zone)})`
    : ` (${called(time_zone)}, its end in ${called(end_time_zone)})`;
};

const LOCAL = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/u;

/** Whether a time says neither a zone nor an offset, and so means whichever the calendar has. */
export const isLocal = (time: string | undefined) =>
  time !== undefined && LOCAL.test(time);

/** What a line says of a local time whose zone the call does not name: the contract refuses it. */
const unnamed = (times: readonly (string | undefined)[], zone: Zone) =>
  times.some(isLocal) && !isNamed(zone)
    ? " in a time zone it does not name: this will be REFUSED"
    : "";

/** From when to when: whole days by their last day, which Google's end is the day after. */
export const spanOf = ({ end, end_time_zone, start, time_zone }: Span) => {
  const zones = `${inZone(time_zone, end_time_zone)}${unnamed([start, end], time_zone)}`;
  const [from, to] = [partsOf(start), partsOf(end)];
  if (from.clock === undefined) {
    const last = to.day > from.day ? dayBefore(to.day) : to.day;
    return `${last === from.day ? `all day ${from.day}` : `${from.day} through ${last}`}${zones}`;
  }
  // An offset both share is said once.
  const first =
    from.offset === to.offset ? `${from.day} ${from.clock}` : moment(start);
  const until =
    from.day === to.day ? `${to.clock}${to.offset ?? ""}` : moment(end);
  return `${first} to ${until}${zones}`;
};

/** When an event is from then on, or only its start, its end or its zones. */
export const timesSaid = ({
  end,
  end_time_zone,
  start,
  time_zone,
}: Partial<Span>) => {
  if (start !== undefined && end !== undefined) {
    return spanOf({ end, end_time_zone, start, time_zone });
  }
  if (start !== undefined) {
    return `start ${moment(start)}${inZone(time_zone, end_time_zone)}${unnamed([start], time_zone)}`;
  }
  if (end !== undefined) {
    if (partsOf(end).clock === undefined) {
      // Google's end of whole days is the day after the last.
      return `last day ${dayBefore(end)}${inZone(time_zone, end_time_zone)}`;
    }
    const zone = end_time_zone === undefined ? time_zone : end_time_zone;
    const other =
      end_time_zone === undefined || time_zone === undefined
        ? ""
        : `, its start in ${called(time_zone)}`;
    return `end ${moment(end)}${inZone(zone)}${unnamed([end], zone)}${other}`;
  }
  const zones = inZone(time_zone, end_time_zone);
  return zones === "" ? undefined : `time zone${zones}`;
};
