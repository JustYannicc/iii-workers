import type { listLimits } from "../../src/contracts.ts";

type Entry = (typeof listLimits.output.Type)["accounts"][number];
type Reading = Entry["readings"][number];

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const time = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

const refused = (entry: Entry, now: number) => {
  if (entry.refused_at === undefined) {
    return;
  }
  if (entry.retry_at !== undefined) {
    return now < entry.retry_at
      ? `Too many requests. Try again after ${time.format(entry.retry_at)}.`
      : undefined;
  }
  return now < entry.refused_at + 86_400_000
    ? `Too many requests at ${time.format(entry.refused_at)}. Retry time unknown.`
    : undefined;
};

const credits = (reading: Reading, now: number) => {
  const { remaining, included, period_end: end, observed_at: at } = reading;
  if (
    reading.unit !== "credits" ||
    remaining === undefined ||
    (end !== undefined && end <= now)
  ) {
    return;
  }
  const allowance =
    included !== undefined && remaining <= included
      ? ` of ${number.format(included)}`
      : "";
  const period = end === undefined ? "" : ` · Period ends ${time.format(end)}`;
  return `${number.format(remaining)}${allowance} credits left${period} · Checked ${time.format(at)}`;
};

export const limitWords = (
  entry: Entry,
  now: number
): { readonly text: string; readonly warning: boolean } | undefined => {
  const warning = refused(entry, now);
  if (warning !== undefined) {
    return { text: warning, warning: true };
  }
  for (const reading of entry.readings) {
    const text = credits(reading, now);
    if (text !== undefined) {
      return { text, warning: false };
    }
  }
  return undefined;
};
