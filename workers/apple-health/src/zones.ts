// Time zones and days: an IANA zone's offset at an instant, and the day an instant falls on. Intl
// is slow and an export asks millions of times, so answers are cached; the caches a hostile file
// could grow with made-up zones and days each have a ceiling. A zone is looked up by what the file
// wrote (detached, as a key) and known by Intl's own name for it, so `america/chicago` and
// `America/Chicago` are one zone, and no zone a record carries is a slice of the file.
import { detached } from "./detached.ts";

interface Zone {
  readonly name: string;
  readonly format: Intl.DateTimeFormat;
}
const zones = new Map<string, Zone | null>();
const MAX_ZONES = 1000;
const MAX_CACHED = 100_000;

const DAY_MS = 86_400_000;
/** Offsets by zone and day, for days without a change of offset in them. */
const dayOffsets = new Map<string, Map<number, number>>();

const ZONE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/u;

/** A zone as Intl knows it, or null for one it does not. */
const zoneOf = (zone: string): Zone | null => {
  let known = zones.get(zone);
  if (known === undefined) {
    if (zones.size >= MAX_ZONES) {
      zones.clear();
    }
    known = null;
    if (ZONE.test(zone)) {
      try {
        const format = new Intl.DateTimeFormat("en-US", {
          timeZone: zone,
          timeZoneName: "longOffset",
        });
        known = { format, name: format.resolvedOptions().timeZone };
      } catch {
        known = null;
      }
    }
    zones.set(detached(zone), known);
  }
  return known;
};

/** Intl's name for an IANA zone the health layer and Intl both take, or undefined. */
export const knownZone = (zone: string): string | undefined =>
  zoneOf(zone)?.name;

/** Minutes east of UTC in an IANA zone at an instant; undefined for a zone Intl does not know. */
export const offsetIn = (zone: string, ms: number): number | undefined => {
  // Intl is slow, and an export asks millions of times: ask once a day, and exactly on the
  // days the offset changes.
  const day = Math.floor(ms / DAY_MS);
  let days = dayOffsets.get(zone);
  const known = days?.get(day);
  if (known !== undefined) {
    return known;
  }
  const atStart = exactOffset(zone, day * DAY_MS);
  if (
    atStart === undefined ||
    atStart !== exactOffset(zone, (day + 1) * DAY_MS - 1)
  ) {
    return atStart === undefined ? undefined : exactOffset(zone, ms);
  }
  if (days === undefined) {
    if (dayOffsets.size >= MAX_ZONES) {
      dayOffsets.clear();
    }
    days = new Map();
    dayOffsets.set(detached(zone), days);
  }
  if (days.size >= MAX_CACHED) {
    days.clear();
  }
  days.set(day, atStart);
  return atStart;
};

const exactOffset = (zone: string, ms: number): number | undefined => {
  const format = zoneOf(zone)?.format;
  if (format === undefined) {
    return undefined;
  }
  const name =
    format.formatToParts(ms).find((part) => part.type === "timeZoneName")
      ?.value ?? "";
  const match = /GMT(?<sign>[+-])(?<h>\d{2}):(?<m>\d{2})/u.exec(name)?.groups;
  if (match === undefined) {
    return 0;
  }
  const total = Number(match.h) * 60 + Number(match.m);
  return match.sign === "-" ? -total : total;
};

/** Whether a zone is one the health layer and Intl both take. */
export const isZone = (zone: string): boolean => knownZone(zone) !== undefined;

const dates = new Map<number, string>();

/** The day an instant falls on at an offset. */
export const localDate = (ms: number, offset: number): string => {
  const day = Math.floor((ms + offset * 60_000) / DAY_MS);
  let date = dates.get(day);
  if (date === undefined) {
    date = new Date(day * DAY_MS).toISOString().slice(0, 10);
    if (dates.size >= MAX_CACHED) {
      dates.clear();
    }
    dates.set(day, date);
  }
  return date;
};
