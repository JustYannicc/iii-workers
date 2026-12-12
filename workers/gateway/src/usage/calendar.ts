const dayMs = 86_400_000;
export const hourMs = 3_600_000;

const formatters = new Map<
  string,
  { date: Intl.DateTimeFormat; clock: Intl.DateTimeFormat }
>();
const forZone = (timeZone: string) => {
  let found = formatters.get(timeZone);
  if (found === undefined) {
    const date = {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    } as const;
    found = {
      date: new Intl.DateTimeFormat("en-CA", date),
      clock: new Intl.DateTimeFormat("en-GB", {
        ...date,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }),
    };
    formatters.set(timeZone, found);
  }
  return found;
};

export const usageDay = (at: number, timeZone: string) =>
  forZone(timeZone).date.format(at);

export const validUsageDay = function validUsageDay(day: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/u.test(day) &&
    Number.isFinite(Date.parse(`${day}T00:00:00Z`)) &&
    new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day
  );
};

export const addUsageDays = function addUsageDays(day: string, count: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * dayMs)
    .toISOString()
    .slice(0, 10);
};

export const usageWeekday = (day: string) =>
  (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
export const usageMonday = (day: string) =>
  addUsageDays(day, -usageWeekday(day));

const wallTime = (at: number, timeZone: string) => {
  const parts = Object.fromEntries(
    forZone(timeZone)
      .clock.formatToParts(at)
      .map((part) => [part.type, part.value])
  );
  return (
    Date.parse(
      `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`
    ) +
    (((at % 1000) + 1000) % 1000)
  );
};

export const usageHour = (at: number, timeZone: string) =>
  new Date(wallTime(at, timeZone)).getUTCHours();

export const usageHourStart = (at: number, timeZone: string) => {
  const wall = wallTime(at, timeZone);
  return at - (wall - Math.floor(wall / hourMs) * hourMs);
};

const wallCandidates = (target: number, timeZone: string) =>
  [target - 36 * hourMs, target + 36 * hourMs].map(
    (near) => target - (wallTime(near, timeZone) - near)
  );

/** First instant of a local date, including a date whose clock skips midnight. */
export const usageDayStart = function usageDayStart(
  day: string,
  timeZone: string
) {
  const target = Date.parse(`${day}T00:00:00Z`);
  const candidates = wallCandidates(target, timeZone);
  const matched = candidates.filter((at) => wallTime(at, timeZone) === target);
  if (matched.length > 0) {
    return Math.min(...matched);
  }
  // Midnight is in a gap. Find the first instant on or after this date.
  let low = Math.min(...candidates);
  let high = Math.max(...candidates);
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (usageDay(mid, timeZone) < day) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
};

/** Shift by calendar days, keeping the wall time when the UTC offset changes. */
export const shiftUsageDays = (at: number, days: number, timeZone: string) => {
  const target = wallTime(at, timeZone) + days * dayMs;
  const candidates = wallCandidates(target, timeZone);
  // On a clock change choose the earlier repeated time, or advance by the size of the gap.
  const matched = candidates.filter(
    (candidate) => wallTime(candidate, timeZone) === target
  );
  return matched.length > 0 ? Math.min(...matched) : Math.max(...candidates);
};
