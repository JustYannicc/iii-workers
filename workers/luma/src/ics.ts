// Luma's iCal feeds, read into events. Luma writes each event as a VEVENT with a UID of
// `evt-…@events.lu.ma`, times in UTC, the address in LOCATION, and its page's link at the start of
// DESCRIPTION ("Get up-to-date information at: https://luma.com/…"). Anything else in a feed
// (a time zone given with TZID, an all-day date) is read too, as RFC 5545 says.
import type { FeedEvent } from "./contracts.ts";

/** Lines with their folds joined (RFC 5545 §3.1). */
const unfold = (text: string): string[] =>
  text
    .replaceAll(/\r\n|\r/gu, "\n")
    .replaceAll(/\n[ \t]/gu, "")
    .split("\n");

const unescape = (value: string) =>
  value.replaceAll(/\\(?<c>[\\;,nN])/gu, (_, c: string) =>
    c === "n" || c === "N" ? "\n" : c
  );

interface Property {
  readonly params: Readonly<Record<string, string>>;
  readonly value: string;
}

/** `NAME;P=V;Q="W":value` → name, params, value. */
const property = (line: string): [string, Property] | undefined => {
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"') {
      quoted = !quoted;
    } else if (c === ":" && !quoted) {
      const [name = "", ...rest] = line.slice(0, i).split(";");
      const params = Object.fromEntries(
        rest.map((p) => {
          const at = p.indexOf("=");
          return [
            p.slice(0, at).toUpperCase(),
            p.slice(at + 1).replaceAll('"', ""),
          ];
        })
      );
      return [name.toUpperCase(), { params, value: line.slice(i + 1) }];
    }
  }
  return undefined;
};

/** The offset of a zone at an instant, in minutes east of UTC. */
const offsetAt = (zone: string, at: number): number => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      second: "2-digit",
      timeZone: zone,
      year: "numeric",
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)])
  );
  const local = Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  return Math.round((local - at) / 60_000);
};

/** A DATE-TIME or DATE value as ISO 8601: UTC for Z or a known TZID, the date alone for a DATE. */
export const timeOf = (prop: Property | undefined): string | null => {
  if (prop === undefined) {
    return null;
  }
  const m =
    /^(?<y>\d{4})(?<mo>\d{2})(?<d>\d{2})(?:T(?<h>\d{2})(?<mi>\d{2})(?<s>\d{2})(?<z>Z)?)?$/u.exec(
      prop.value.trim()
    );
  if (m?.groups === undefined) {
    return null;
  }
  const { d, h, mi, mo, s, y, z } = m.groups;
  if (h === undefined) {
    return `${y}-${mo}-${d}`;
  }
  const wall = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s)
  );
  const zone = prop.params.TZID;
  if (z === "Z" || zone === undefined) {
    return new Date(wall).toISOString();
  }
  try {
    // Twice, so a wall time near a daylight-saving change lands on the offset in force then.
    const first = wall - offsetAt(zone, wall) * 60_000;
    return new Date(wall - offsetAt(zone, first) * 60_000).toISOString();
  } catch {
    return new Date(wall).toISOString();
  }
};

const EVENT_ID = /\bevt-[A-Za-z0-9]+/u;
const LINK = /https:\/\/(?:lu\.ma|luma\.com)\/[^\s"<>]+/u;

/** A property's text, unescaped; null when absent or empty. */
const textOf =
  (props: ReadonlyMap<string, Property>) =>
  (name: string): string | null => {
    const value = props.get(name)?.value;
    return value === undefined || value === "" ? null : unescape(value);
  };

/** Whether a body is an iCalendar at all: an error page or an empty body is not an empty calendar. */
export const isCalendar = (text: string) =>
  /^\s*BEGIN:VCALENDAR\b/u.test(text) && /\bEND:VCALENDAR\s*$/u.test(text);

/** Every VEVENT in a feed, in the order the feed has them. */
export const parseFeed = (text: string) => {
  const events: FeedEvent[] = [];
  const unreadable = { missing_uid: 0, unreadable_start: 0 };
  let current: Map<string, Property> | undefined;
  for (const line of unfold(text)) {
    if (line === "BEGIN:VEVENT") {
      current = new Map();
    } else if (line === "END:VEVENT" && current !== undefined) {
      const text_ = textOf(current);
      const uid = text_("UID");
      const start = timeOf(current.get("DTSTART"));
      if (uid === null) {
        unreadable.missing_uid += 1;
      } else if (start === null) {
        unreadable.unreadable_start += 1;
      } else {
        const description = text_("DESCRIPTION");
        const url = text_("URL") ?? LINK.exec(description ?? "")?.[0] ?? null;
        events.push({
          description,
          end_at: timeOf(current.get("DTEND")),
          event_id:
            EVENT_ID.exec(uid)?.[0] ?? EVENT_ID.exec(url ?? "")?.[0] ?? null,
          location: text_("LOCATION"),
          name: text_("SUMMARY") ?? "",
          start_at: start,
          status: text_("STATUS"),
          uid,
          url,
        });
      }
      current = undefined;
    } else if (current !== undefined) {
      const parsed = property(line);
      // The first of a repeated property is kept, as calendar apps show it.
      if (parsed !== undefined && !current.has(parsed[0])) {
        current.set(parsed[0], parsed[1]);
      }
    }
  }
  return { events, unreadable_events: unreadable };
};

/** Events in a window: ending after `after` (now unless given), starting before `before`. */
export const within = (
  events: readonly FeedEvent[],
  window: {
    readonly after?: string | undefined;
    readonly before?: string | undefined;
  },
  now: Date
): FeedEvent[] => {
  const from = Date.parse(window.after ?? now.toISOString());
  const to =
    window.before === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(window.before);
  return events
    .filter((event) => {
      const start = Date.parse(event.start_at);
      const end = event.end_at === null ? start : Date.parse(event.end_at);
      return end >= from && start < to;
    })
    .toSorted((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
};
