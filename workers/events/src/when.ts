// The times a search names: a moment, or how far back from now.

const UNITS: Record<string, number> = {
  d: 86_400_000,
  h: 3_600_000,
  m: 60_000,
  s: 1000,
  w: 604_800_000,
};

/**
 * `text` as Unix milliseconds: an ISO 8601 time or date (UTC unless it names a zone), or a span
 * back from `now` such as `30m`, `24h`, `7d`, `2w`. `undefined` when it is neither.
 */
export const parseWhen = (text: string, now: number): number | undefined => {
  const trimmed = text.trim();
  const back = /^(?<count>\d+(?:\.\d+)?)\s*(?<unit>[smhdw])$/iu.exec(trimmed);
  if (back?.groups !== undefined) {
    const unit = UNITS[back.groups.unit?.toLowerCase() ?? ""] ?? 0;
    return now - Number(back.groups.count) * unit;
  }
  if (trimmed.toLowerCase() === "now") {
    return now;
  }
  // A date, or a date and a time, with or without a zone. Without one it is UTC, as a date alone
  // is: `Date.parse` would read it in the zone of the machine the worker runs on.
  const moment =
    /^(?<date>\d{4}-\d{2}-\d{2})(?:[T ](?<time>\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(?<zone>Z|[+-]\d{2}:?\d{2})?)?$/iu.exec(
      trimmed
    )?.groups;
  if (moment === undefined) {
    return undefined;
  }
  const time = Date.parse(
    moment.time === undefined
      ? `${moment.date}T00:00:00Z`
      : `${moment.date}T${moment.time}${moment.zone ?? "Z"}`
  );
  return Number.isNaN(time) ? undefined : time;
};

/** Unix milliseconds as ISO 8601 in UTC. */
export const iso = (time: number): string => new Date(time).toISOString();
