// iCalendar (RFC 5545) text, read and written: the events of an .ics file as Google's event
// bodies, and Google's events as an .ics file. Only what an event's when, what and where need.
import type { GoogleEvent } from "./google.ts";

/** One event read from an .ics file, as Google's import takes it. */
export interface IcsEvent {
  readonly uid: string;
  readonly summary: string;
  readonly description: string | undefined;
  readonly location: string | undefined;
  readonly start: Readonly<Record<string, string>>;
  readonly end: Readonly<Record<string, string>>;
  readonly recurrence: readonly string[];
  /** A time without a zone, meant in the calendar's own. */
  readonly floating: boolean;
}

// A long line goes on in the next one, which starts with a space or a tab.
const unfold = (text: string) =>
  text.replaceAll(/\r?\n[ \t]/gu, "").split(/\r?\n/u);

const unescape = (value: string) =>
  value.replaceAll(/\\(?<char>[\\;,nN])/gu, (_, char: string) =>
    char === "n" || char === "N" ? "\n" : char
  );

const escape = (value: string) =>
  value.replaceAll(/[\\;,]/gu, (char) => `\\${char}`).replaceAll("\n", "\\n");

interface Property {
  readonly name: string;
  readonly params: Readonly<Record<string, string>>;
  readonly value: string;
  readonly line: string;
}

const propertyOf = (line: string): Property | undefined => {
  const colon = line.indexOf(":");
  if (colon <= 0) {
    return undefined;
  }
  const [name = "", ...params] = line.slice(0, colon).split(";");
  return {
    line,
    name: name.toUpperCase(),
    params: Object.fromEntries(
      params.flatMap((each) => {
        const [key, value] = each.split("=");
        return key === undefined || value === undefined
          ? []
          : [[key.toUpperCase(), value.replaceAll('"', "")]];
      })
    ),
    value: line.slice(colon + 1),
  };
};

const DATE = /^(?<y>\d{4})(?<m>\d{2})(?<d>\d{2})$/u;
const DATE_TIME =
  /^(?<y>\d{4})(?<m>\d{2})(?<d>\d{2})T(?<hh>\d{2})(?<mm>\d{2})(?<ss>\d{2})(?<z>Z?)$/u;

/** A DTSTART or DTEND as Google's start or end; floating when it names no zone. */
const timeOf = (property: Property) => {
  const day = DATE.exec(property.value)?.groups;
  if (day !== undefined) {
    return { floating: false, time: { date: `${day.y}-${day.m}-${day.d}` } };
  }
  const at = DATE_TIME.exec(property.value)?.groups;
  if (at === undefined) {
    return null;
  }
  const local = `${at.y}-${at.m}-${at.d}T${at.hh}:${at.mm}:${at.ss}`;
  if (at.z === "Z") {
    return { floating: false, time: { dateTime: `${local}Z` } };
  }
  const zone = property.params.TZID;
  return zone === undefined
    ? { floating: true, time: { dateTime: local } }
    : { floating: false, time: { dateTime: local, timeZone: zone } };
};

const nextDay = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);

const RECURRENCE = new Set(["RRULE", "EXRULE", "RDATE", "EXDATE"]);

/** The events of an .ics file; one it cannot read is named by its UID (or position) and why. */
export const readIcs = (text: string) => {
  const events: IcsEvent[] = [];
  const unreadable: { uid: string; reason: string }[] = [];
  let block: Property[] | undefined;
  for (const line of unfold(text)) {
    if (/^BEGIN:VEVENT$/iu.test(line)) {
      block = [];
    } else if (/^END:VEVENT$/iu.test(line) && block !== undefined) {
      const found = eventOf(block, events.length + unreadable.length + 1);
      if ("reason" in found) {
        unreadable.push(found);
      } else {
        events.push(found);
      }
      block = undefined;
    } else if (block !== undefined) {
      const property = propertyOf(line);
      if (property !== undefined) {
        block.push(property);
      }
    }
  }
  return { events, unreadable };
};

type Read = IcsEvent | { uid: string; reason: string };

const eventOf = (block: readonly Property[], position: number): Read => {
  const get = (name: string) => block.find((each) => each.name === name);
  const uid = get("UID")?.value ?? `event ${position}`;
  const startProperty = get("DTSTART");
  const start = startProperty === undefined ? null : timeOf(startProperty);
  if (start === null || get("UID") === undefined) {
    return { reason: "it has no UID or no DTSTART Google can read", uid };
  }
  const endProperty = get("DTEND");
  const end = endProperty === undefined ? null : timeOf(endProperty);
  // Without an end, a day lasts the day and a moment takes no time (RFC 5545, 3.6.1).
  const endTime =
    end?.time ??
    ("date" in start.time && start.time.date !== undefined
      ? { date: nextDay(start.time.date) }
      : start.time);
  const text = (name: string) => {
    const value = get(name)?.value;
    return value === undefined ? undefined : unescape(value);
  };
  const event: IcsEvent = {
    description: text("DESCRIPTION"),
    end: endTime,
    floating: start.floating || (end?.floating ?? false),
    location: text("LOCATION"),
    recurrence: block
      .filter((each) => RECURRENCE.has(each.name))
      .map((each) => each.line),
    start: start.time,
    summary: text("SUMMARY") ?? "",
    uid,
  };
  return event;
};

const stamp = (iso: string) =>
  iso.replaceAll(/[-:]/gu, "").replace(/\.\d+/u, "");

const icsTime = (name: string, time: GoogleEvent["start"]) => {
  if (time?.date !== undefined) {
    return `${name};VALUE=DATE:${time.date.replaceAll("-", "")}`;
  }
  if (time?.dateTime === undefined) {
    return null;
  }
  // As UTC: the moment is the same wherever it is read.
  return `${name}:${stamp(new Date(time.dateTime).toISOString())}`;
};

// Lines longer than 75 octets go on in the next, after a space (RFC 5545, 3.1).
const fold = (line: string) =>
  line.length <= 74 ? line : (line.match(/.{1,73}/gu) ?? [line]).join("\r\n ");

/** Google's events as an .ics file, one VEVENT each. */
export const writeIcs = (
  name: string,
  events: readonly GoogleEvent[],
  now: Date
) => {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//iii-workers//google-calendar//EN",
    `X-WR-CALNAME:${escape(name)}`,
  ];
  for (const event of events) {
    const start = icsTime("DTSTART", event.start);
    if (event.status === "cancelled" || start === null) {
      continue;
    }
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escape(event.iCalUID ?? `${event.id}@google.com`)}`,
      `DTSTAMP:${stamp(now.toISOString())}`,
      start,
      ...[icsTime("DTEND", event.end)].filter((each) => each !== null),
      `SUMMARY:${escape(event.summary ?? "")}`,
      ...(event.description === undefined
        ? []
        : [`DESCRIPTION:${escape(event.description)}`]),
      ...(event.location === undefined
        ? []
        : [`LOCATION:${escape(event.location)}`]),
      ...(event.recurrence ?? []),
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
};
