// Google's events as an .ics file (RFC 5545): each series with its rules at its wall clock, a
// cancelled occurrence as an EXDATE, a changed one as its own VEVENT with RECURRENCE-ID.
import type { GoogleEvent as Read } from "./google.ts";
import { escape } from "./ics.ts";
import { zoneParts } from "./time-math.ts";

/** An event as a file tells it, which needs no version. */
type GoogleEvent = Omit<Read, "fingerprint">;

const stamp = (iso: string) =>
  iso.replaceAll(/[-:]/gu, "").replace(/\.\d+/u, "");

/** A time as a property line: a day, the wall clock in its zone with TZID, or else UTC. */
const icsTime = (
  name: string,
  time: GoogleEvent["start"],
  zone: string | undefined
) => {
  if (time?.date !== undefined) {
    return `${name};VALUE=DATE:${time.date.replaceAll("-", "")}`;
  }
  if (time?.dateTime === undefined) {
    return null;
  }
  const at = Date.parse(time.dateTime);
  const tz = time.timeZone ?? zone;
  if (tz !== undefined) {
    try {
      // A repeating event repeats at the same wall clock in its zone, summer and winter.
      const wall = new Date(zoneParts(tz, at)).toISOString();
      return `${name};TZID=${tz}:${stamp(wall).replace("Z", "")}`;
    } catch {
      // A zone Intl does not know: the moment in UTC.
    }
  }
  return `${name}:${stamp(new Date(at).toISOString())}`;
};

// Lines longer than 75 octets go on in the next, after a space (RFC 5545, 3.1).
const fold = (line: string) => {
  const parts: string[] = [];
  let current = "";
  let octets = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (octets + size > (parts.length === 0 ? 75 : 74)) {
      parts.push(current);
      current = "";
      octets = 0;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join("\r\n ");
};

const lines = (event: GoogleEvent, now: Date, extra: readonly string[]) => {
  const zone = event.start?.timeZone;
  const start = icsTime("DTSTART", event.start, zone);
  if (start === null) {
    return [];
  }
  const original =
    event.recurringEventId === undefined
      ? []
      : [icsTime("RECURRENCE-ID", event.originalStartTime, zone)].filter(
          (each) => each !== null
        );
  return [
    "BEGIN:VEVENT",
    `UID:${escape(event.iCalUID ?? `${event.recurringEventId ?? event.id}@google.com`)}`,
    `DTSTAMP:${stamp(now.toISOString())}`,
    start,
    ...[icsTime("DTEND", event.end, zone)].filter((each) => each !== null),
    ...original,
    `SUMMARY:${escape(event.summary ?? "")}`,
    ...(event.description === undefined
      ? []
      : [`DESCRIPTION:${escape(event.description)}`]),
    ...(event.location === undefined
      ? []
      : [`LOCATION:${escape(event.location)}`]),
    ...(event.recurrence ?? []),
    ...extra,
    "END:VEVENT",
  ];
};

/**
 * Google's events, as a calendar's list gives them without single events, as an .ics file: each
 * series with its rules, a cancelled occurrence as an EXDATE of its series, a changed one as its
 * own VEVENT with RECURRENCE-ID.
 */
export const writeIcs = (
  name: string,
  events: readonly GoogleEvent[],
  now: Date
) => {
  const removed = new Map<string, string[]>();
  for (const event of events) {
    if (event.status === "cancelled" && event.recurringEventId !== undefined) {
      const series = events.find((each) => each.id === event.recurringEventId);
      const exdate = icsTime(
        "EXDATE",
        event.originalStartTime,
        series?.start?.timeZone
      );
      if (exdate !== null) {
        removed.set(event.recurringEventId, [
          ...(removed.get(event.recurringEventId) ?? []),
          exdate,
        ]);
      }
    }
  }
  const body = events
    .filter((event) => event.status !== "cancelled")
    .flatMap((event) => lines(event, now, removed.get(event.id) ?? []));
  return `${[
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//iii-workers//google-calendar//EN",
    `X-WR-CALNAME:${escape(name)}`,
    ...body,
    "END:VCALENDAR",
  ]
    .map(fold)
    .join("\r\n")}\r\n`;
};
