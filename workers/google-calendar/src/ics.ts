// iCalendar (RFC 5545) text read: the events of an .ics file as Google's event bodies. Only what an
// event's when, what and where need; alarms are skipped, and changed occurrences are named, not
// imported. Writing is in ics-write.ts.
import { ianaZone } from "./ics-zones.ts";
import { isRealTime } from "./shapes.ts";

/** One event read from an .ics file, as Google's import takes it. */
export interface IcsEvent {
  readonly uid: string;
  readonly summary: string;
  readonly description: string | undefined;
  readonly location: string | undefined;
  readonly start: Readonly<Record<string, string>>;
  readonly end: Readonly<Record<string, string>>;
  readonly recurrence: readonly string[];
  /** It says it is private or confidential, so only its calendar's writers may read its details. */
  readonly isPrivate: boolean;
  /** A time without a zone, meant in the calendar's own. */
  readonly floating: boolean;
}

// A long line goes on in the next, which starts with a space or a tab (RFC 5545, 3.1).
const unfold = (text: string) =>
  text.replaceAll(/\r?\n[ \t]/gu, "").split(/\r?\n/u);

const unescape = (value: string) =>
  value.replaceAll(/\\(?<char>[\\;,nN])/gu, (_, char: string) =>
    char === "n" || char === "N" ? "\n" : char
  );

/** A text value as RFC 5545 writes it. */
export const escape = (value: string) =>
  value
    .replaceAll(/[\\;,]/gu, (char) => `\\${char}`)
    .replaceAll(/\r?\n/gu, "\\n");

interface Property {
  readonly name: string;
  readonly params: Readonly<Record<string, string>>;
  readonly value: string;
  readonly line: string;
}

/** Where a property's name and parameters end: the first colon outside quotes. */
const valueStart = (line: string) => {
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      quoted = !quoted;
    } else if (char === ":" && !quoted) {
      return index;
    }
  }
  return -1;
};

const propertyOf = (line: string): Property | undefined => {
  const colon = valueStart(line);
  if (colon <= 0) {
    return undefined;
  }
  const [name = "", ...params] = line.slice(0, colon).split(";");
  return {
    line,
    name: name.toUpperCase(),
    params: Object.fromEntries(
      params.flatMap((each) => {
        const equals = each.indexOf("=");
        return equals <= 0
          ? []
          : [
              [
                each.slice(0, equals).toUpperCase(),
                each.slice(equals + 1).replaceAll('"', ""),
              ],
            ];
      })
    ),
    value: line.slice(colon + 1),
  };
};

const DATE = /^(?<y>\d{4})(?<m>\d{2})(?<d>\d{2})$/u;
const DATE_TIME =
  /^(?<y>\d{4})(?<m>\d{2})(?<d>\d{2})T(?<hh>\d{2})(?<mm>\d{2})(?<ss>\d{2})(?<z>Z?)$/u;

type Time =
  | {
      readonly floating: boolean;
      readonly time: Readonly<Record<string, string>>;
    }
  | { readonly reason: string };

/** A DTSTART or DTEND as Google's start or end; floating when it names no zone. */
const timeOf = (property: Property): Time => {
  if (!isRealTime(property.value)) {
    return {
      reason: `${property.name} ${property.value} is not a date or a time`,
    };
  }
  const day = DATE.exec(property.value)?.groups;
  if (day !== undefined) {
    return { floating: false, time: { date: `${day.y}-${day.m}-${day.d}` } };
  }
  const at = DATE_TIME.exec(property.value)?.groups;
  if (at === undefined) {
    return {
      reason: `${property.name} ${property.value} is not a date or a time`,
    };
  }
  const local = `${at.y}-${at.m}-${at.d}T${at.hh}:${at.mm}:${at.ss}`;
  if (at.z === "Z") {
    return { floating: false, time: { dateTime: `${local}Z` } };
  }
  const tzid = property.params.TZID;
  if (tzid === undefined) {
    return { floating: true, time: { dateTime: local } };
  }
  const zone = ianaZone(tzid);
  return zone === undefined
    ? { reason: `its time zone ${tzid} is not one Google knows` }
    : { floating: false, time: { dateTime: local, timeZone: zone } };
};

const count = (part: string | undefined) => Number(part ?? 0);

const DURATION =
  /^(?<sign>[+-]?)P(?:(?<w>\d+)W)?(?:(?<d>\d+)D)?(?:T(?:(?<h>\d+)H)?(?:(?<m>\d+)M)?(?:(?<s>\d+)S)?)?$/u;

/** The milliseconds of an RFC 5545 duration (3.3.6), or null. */
const durationOf = (value: string) => {
  const parts = DURATION.exec(value)?.groups;
  if (parts === undefined) {
    return null;
  }
  const seconds =
    count(parts.w) * 604_800 +
    count(parts.d) * 86_400 +
    count(parts.h) * 3600 +
    count(parts.m) * 60 +
    count(parts.s);
  return (parts.sign === "-" ? -1 : 1) * seconds * 1000;
};

/** The end a start and a duration make, in the start's form. */
const plus = (start: Readonly<Record<string, string>>, ms: number) => {
  if (start.date !== undefined) {
    const date = new Date(Date.parse(`${start.date}T00:00:00Z`) + ms);
    return { date: date.toISOString().slice(0, 10) };
  }
  const dateTime = start.dateTime ?? "";
  const utc = dateTime.endsWith("Z");
  const moved = new Date(Date.parse(utc ? dateTime : `${dateTime}Z`) + ms)
    .toISOString()
    .replace(".000Z", utc ? "Z" : "");
  return { ...start, dateTime: moved };
};

const RECURRENCE = new Set(["RRULE", "EXRULE", "RDATE", "EXDATE"]);

type Read = IcsEvent | { uid: string; reason: string };

/**
 * An event's end: its DTEND, else its start plus its DURATION, else a day for a day and no time for
 * a moment (RFC 5545, 3.6.1).
 */
const endOf = (
  start: Readonly<Record<string, string>>,
  dtend: Property | undefined,
  duration: Property | undefined
): Time => {
  if (dtend !== undefined) {
    return timeOf(dtend);
  }
  const length = durationOf(duration?.value ?? "");
  if (length !== null) {
    return { floating: false, time: plus(start, length) };
  }
  return {
    floating: false,
    time: plus(start, start.date === undefined ? 0 : 86_400_000),
  };
};

const eventOf = (block: readonly Property[], position: number): Read => {
  const get = (name: string) => block.find((each) => each.name === name);
  const uid = get("UID")?.value ?? `event ${position}`;
  if (get("UID") === undefined) {
    return { reason: "it has no UID", uid };
  }
  // A changed occurrence shares its series' UID; imported on its own it would replace the series.
  if (get("RECURRENCE-ID") !== undefined) {
    return {
      reason:
        "it changes one occurrence of a series; the series is imported as it repeats",
      uid,
    };
  }
  const startProperty = get("DTSTART");
  if (startProperty === undefined) {
    return { reason: "it has no DTSTART", uid };
  }
  const start = timeOf(startProperty);
  if ("reason" in start) {
    return { reason: start.reason, uid };
  }
  const end = endOf(start.time, get("DTEND"), get("DURATION"));
  if ("reason" in end) {
    return { reason: end.reason, uid };
  }
  const text = (name: string) => {
    const value = get(name)?.value;
    return value === undefined ? undefined : unescape(value);
  };
  return {
    description: text("DESCRIPTION"),
    end: end.time,
    floating: start.floating || end.floating,
    // One without a CLASS is public to whoever sees the calendar; a CLASS nobody knows is private
    // (RFC 5545, 3.8.1.3).
    isPrivate: (get("CLASS")?.value ?? "PUBLIC").toUpperCase() !== "PUBLIC",
    location: text("LOCATION"),
    recurrence: block
      .filter((each) => RECURRENCE.has(each.name))
      .map((each) => each.line),
    start: start.time,
    summary: text("SUMMARY") ?? "",
    uid,
  };
};

/** The events of an .ics file; one it cannot read is named by its UID (or position) and why. */
export const readIcs = (text: string) => {
  const events: IcsEvent[] = [];
  const unreadable: { uid: string; reason: string }[] = [];
  let block: Property[] | undefined;
  // Inside an event, an alarm's lines (and any other component's) are the alarm's own.
  let nested = 0;
  for (const line of unfold(text)) {
    if (/^BEGIN:VEVENT$/iu.test(line)) {
      block = [];
      nested = 0;
    } else if (block !== undefined && /^BEGIN:/iu.test(line)) {
      nested += 1;
    } else if (block !== undefined && nested > 0 && /^END:/iu.test(line)) {
      nested -= 1;
    } else if (/^END:VEVENT$/iu.test(line) && block !== undefined) {
      const found = eventOf(block, events.length + unreadable.length + 1);
      if ("reason" in found) {
        unreadable.push(found);
      } else {
        events.push(found);
      }
      block = undefined;
    } else if (block !== undefined && nested === 0) {
      const property = propertyOf(line);
      if (property !== undefined) {
        block.push(property);
      }
    }
  }
  return { events, unreadable };
};
