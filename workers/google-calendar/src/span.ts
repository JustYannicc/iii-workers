// Times as a person reads them: a day, a clock with its offset, and from when to when.
import { bare, line, nothing, own } from "person-approval/line";
import type { Said } from "person-approval/line";

const TIME =
  /^(?<day>\d{4}-\d{2}-\d{2})(?:T(?<clock>\d{2}:\d{2})(?<seconds>:\d{2}(?:\.\d+)?)?(?<offset>Z|[+-]\d{2}:\d{2})?)?$/u;

/** An offset as people say it: ` UTC-6`, ` UTC+5:30`. */
const zoneOf = (offset: string): Said => {
  const { hours = "", minutes = "00" } =
    /^(?<hours>[+-]\d{2}):(?<minutes>\d{2})$/u.exec(offset)?.groups ?? {};
  const said = `${hours.replace(/0(?=\d)/u, "")}${minutes === "00" ? "" : `:${minutes}`}`;
  return /[1-9]/u.test(said) ? line` ${bare(`UTC${said}`)}` : own(" UTC");
};

const offsetSaid = (offset: string | undefined) =>
  offset === undefined ? nothing : zoneOf(offset);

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
    offset,
  };
};

/** One moment: `2026-12-09 10:00 UTC+1`, or a day alone. */
export const moment = (time: string) => {
  const { clock, day, offset } = partsOf(time);
  return clock === undefined
    ? bare(day)
    : line`${bare(day)} ${bare(clock)}${offsetSaid(offset)}`;
};

/**
 * A moment by its day alone, beside another whose clock the line says: undefined where the two are not
 * said in one offset, since the day could then be another than the person's.
 */
export const dayBeside = (time: string, other: string | undefined) =>
  other !== undefined && partsOf(time).offset === partsOf(other).offset
    ? bare(partsOf(time).day)
    : undefined;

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

export const zoneCalled = (zone: string) =>
  zone === "UTC" ? own("UTC") : bare(zone);

const called = (zone: string | null) =>
  zone === null ? own("no time zone") : zoneCalled(zone);

/** The zones a call gives, which the event then has, whatever its times say. */
export const inZone = (time_zone: Zone, end_time_zone?: Zone) => {
  if (time_zone === undefined && end_time_zone === undefined) {
    return nothing;
  }
  if (end_time_zone === undefined || end_time_zone === time_zone) {
    return line` (${called(time_zone ?? null)})`;
  }
  return time_zone === undefined
    ? line` (its end in ${called(end_time_zone)})`
    : line` (${called(time_zone)}, its end in ${called(end_time_zone)})`;
};

const LOCAL = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/u;

/** Whether a time says neither a zone nor an offset, and so means whichever the calendar has. */
export const isLocal = (time: string | undefined) =>
  time !== undefined && LOCAL.test(time);

/** What a line says of a local time whose zone the call does not name: the contract refuses it. */
const unnamed = (times: readonly (string | undefined)[], zone: Zone) =>
  times.some(isLocal) && !isNamed(zone)
    ? own(" in a time zone it does not name: this will be REFUSED")
    : nothing;

/** From when to when: whole days by their last day, which Google's end is the day after. */
export const spanOf = ({ end, end_time_zone, start, time_zone }: Span) => {
  const zones = line`${inZone(time_zone, end_time_zone)}${unnamed([start, end], time_zone)}`;
  const [from, to] = [partsOf(start), partsOf(end)];
  if (from.clock === undefined) {
    const last = to.day > from.day ? dayBefore(to.day) : to.day;
    const days =
      last === from.day
        ? line`all day ${bare(from.day)}`
        : line`${bare(from.day)} through ${bare(last)}`;
    return line`${days}${zones}`;
  }
  // An offset both share is said once.
  const first =
    from.offset === to.offset
      ? line`${bare(from.day)} ${bare(from.clock)}`
      : moment(start);
  const until =
    from.day === to.day && to.clock !== undefined
      ? line`${bare(to.clock)}${offsetSaid(to.offset)}`
      : moment(end);
  return line`${first} to ${until}${zones}`;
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
    return line`start ${moment(start)}${inZone(time_zone, end_time_zone)}${unnamed([start], time_zone)}`;
  }
  if (end !== undefined) {
    if (partsOf(end).clock === undefined) {
      // Google's end of whole days is the day after the last.
      return line`last day ${bare(dayBefore(end))}${inZone(time_zone, end_time_zone)}`;
    }
    const zone = end_time_zone === undefined ? time_zone : end_time_zone;
    const other =
      end_time_zone === undefined || time_zone === undefined
        ? nothing
        : line`, its start in ${called(time_zone)}`;
    return line`end ${moment(end)}${inZone(zone)}${unnamed([end], zone)}${other}`;
  }
  return time_zone === undefined && end_time_zone === undefined
    ? undefined
    : line`time zone${inZone(time_zone, end_time_zone)}`;
};
