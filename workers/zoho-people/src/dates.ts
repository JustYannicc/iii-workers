// Dates between callers and Zoho People. Callers always use ISO dates (2026-03-05) and local
// times (2026-03-05T09:30); Zoho wants many dates in the organisation's own format, which only
// its settings show (dd-MMM-yyyy unless an admin changed it), and answers in it too.
import { numberOf } from "./answers.ts";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const TOKENS = /yyyy|MMM|MM|dd|HH|hh|mm|ss|a/gu;

/** A date (YYYY-MM-DD) or a local time (YYYY-MM-DDTHH:MM[:SS]) in a Zoho format such as dd-MMM-yyyy. */
export const formatDate = (iso: string, format: string): string => {
  const [date = "", time = ""] = iso.split("T");
  const [year = "", month = "", day = ""] = date.split("-");
  const [hour = "00", minute = "00", second = "00"] = time.split(":");
  const parts: Record<string, string> = {
    HH: hour,
    MM: month,
    MMM: MONTHS[Number(month) - 1] ?? month,
    dd: day,
    mm: minute,
    ss: second,
    yyyy: year,
  };
  return format.replaceAll(TOKENS, (token) => parts[token] ?? token);
};

const escape = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\/]/gu, "\\$&");

// The hour on a 24-hour clock, from HH, or from hh with AM or PM.
const hour24 = (found: Record<string, string>): string | undefined => {
  if (found.HH !== undefined) {
    return found.HH;
  }
  if (found.hh === undefined) {
    return undefined;
  }
  const twelve = Number(found.hh) % 12;
  const pm = found.a?.toUpperCase() === "PM";
  return String(pm ? twelve + 12 : twelve).padStart(2, "0");
};

/**
 * A date or a time Zoho wrote in `format`, as ISO (YYYY-MM-DD, or YYYY-MM-DDTHH:MM[:SS] when the
 * format has a time); undefined when it does not fit, such as Zoho's "-" for nothing.
 */
export const parseDate = (text: string, format: string): string | undefined => {
  const names: string[] = [];
  const pattern = escape(format).replaceAll(TOKENS, (token) => {
    names.push(token);
    if (token === "MMM") {
      return "([A-Za-z]{3})";
    }
    return token === "a" ? "([AaPp][Mm])" : `(\\d{${token.length}})`;
  });
  const match = new RegExp(`^${pattern}$`, "u").exec(text.trim());
  if (match === null) {
    return undefined;
  }
  const found: Record<string, string> = {};
  for (const [index, name] of names.entries()) {
    found[name] = match[index + 1] ?? "";
  }
  const month =
    found.MMM === undefined
      ? found.MM
      : String(
          MONTHS.findIndex(
            (each) => each.toLowerCase() === found.MMM?.toLowerCase()
          ) + 1
        ).padStart(2, "0");
  if (month === undefined || month === "00" || found.yyyy === undefined) {
    return undefined;
  }
  const date = `${found.yyyy}-${month}-${found.dd ?? "01"}`;
  const hour = hour24(found);
  if (hour === undefined) {
    return date;
  }
  const seconds = found.ss === undefined ? "" : `:${found.ss}`;
  return `${date}T${hour}:${found.mm ?? "00"}${seconds}`;
};

/** Zoho's "HH:MM" durations as decimal hours: "07:45" is 7.75. Undefined for "-". */
export const hoursOf = (text: unknown): number | undefined => {
  const match = /^(?<hours>-?\d+):(?<minutes>\d{2})$/u.exec(
    typeof text === "string" ? text.trim() : ""
  );
  if (match?.groups === undefined) {
    return undefined;
  }
  // "-00:30" is half an hour short: the sign is the text's, since -0 is not below 0.
  const sign = match.groups.hours?.startsWith("-") === true ? -1 : 1;
  const whole =
    Math.abs(Number(match.groups.hours)) + Number(match.groups.minutes) / 60;
  return (sign * Math.round(whole * 100)) / 100;
};

const ISO = ["yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd HH:mm", "yyyy-MM-dd hh:mm a"];

/** A day Zoho wrote, in the organisation's format or ISO; undefined for "-" or nothing. */
export const dayOf = (text: unknown, format: string): string | undefined => {
  if (typeof text !== "string") {
    return undefined;
  }
  for (const each of [format, "yyyy-MM-dd", "dd-MMM-yyyy"]) {
    const day = parseDate(text, each);
    if (day !== undefined && !day.includes("T")) {
      return day;
    }
  }
  return undefined;
};

/** A date and time Zoho wrote in one of the ways it writes them; undefined for "-" or nothing. */
export const timeOf = (text: unknown, format: string): string | undefined => {
  if (typeof text !== "string") {
    return undefined;
  }
  const formats = [
    ...ISO,
    `${format} HH:mm:ss`,
    `${format} HH:mm`,
    `${format} hh:mm a`,
    `${format} - hh:mm a`,
    "dd-MMM-yyyy - hh:mm a",
    "dd-MMM-yyyy hh:mm a",
  ];
  for (const each of formats) {
    const time = parseDate(text, each);
    if (time?.includes("T") === true) {
      return time;
    }
  }
  return undefined;
};

/** A time of day Zoho wrote as 09:30, 9:30 AM or 09:30AM, as HH:MM. */
export const clockOf = (text: unknown): string | undefined => {
  const match = /^(?<h>\d{1,2}):(?<m>\d{2})\s*(?<half>[AaPp][Mm])?$/u.exec(
    typeof text === "string" ? text.trim() : ""
  );
  if (match?.groups === undefined) {
    return undefined;
  }
  const { h = "0", half, m = "00" } = match.groups;
  const hour =
    half === undefined
      ? Number(h)
      : (Number(h) % 12) + (half.toUpperCase() === "PM" ? 12 : 0);
  return hour > 23 ? undefined : `${String(hour).padStart(2, "0")}:${m}`;
};

/** Minutes since midnight as HH:MM: Zoho's 600 is 10:00. */
export const clockOfMinutes = (minutes: unknown): string | undefined => {
  const value = numberOf(minutes) ?? Number.NaN;
  if (!Number.isInteger(value) || value < 0 || value >= 24 * 60) {
    return undefined;
  }
  const hours = String(Math.floor(value / 60)).padStart(2, "0");
  return `${hours}:${String(value % 60).padStart(2, "0")}`;
};

/** Hours as Zoho takes them, to the minute: 1.33 is 1:20, which 1:20 is answered as. */
export const inMinutes = (hours: number): string => {
  const minutes = Math.round(hours * 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
};

/** HH:MM as minutes since midnight, as Zoho's regularization takes them. */
export const minutesOf = (clock: string): number => {
  const [hours = "0", minutes = "0"] = clock.split(":");
  return Number(hours) * 60 + Number(minutes);
};
