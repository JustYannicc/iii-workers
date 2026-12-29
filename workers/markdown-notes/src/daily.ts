// Which file is a day's daily note. Pure: a date, the settings' pattern and folder in, a path out.
import path from "node:path";

/** Today as YYYY-MM-DD in a time zone. */
export const today = (timeZone: string, now: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  }).format(now);

/** The date tokens formatDate knows, longest first. */
export const TOKENS = ["YYYY", "YY", "MM", "M", "DD", "D"] as const;

const TOKEN = /YYYY|YY|MM|M|DD|D|\[[^\]]*\]/gu;

/** A YYYY-MM-DD date in the subset of Obsidian's (Moment's) date format the settings allow. */
export const formatDate = (date: string, pattern: string): string => {
  const [year = "", month = "", day = ""] = date.split("-");
  const values: Record<string, string> = {
    D: String(Number(day)),
    DD: day,
    M: String(Number(month)),
    MM: month,
    YY: year.slice(2),
    YYYY: year,
  };
  return pattern.replaceAll(TOKEN, (token) =>
    token.startsWith("[") ? token.slice(1, -1) : (values[token] ?? token)
  );
};

/** The daily note's path for a date, relative to the notes folder. */
export const dailyPath = (
  date: string,
  folder: string,
  pattern: string
): string =>
  path.posix.join(
    folder.replaceAll(/^\/+|\/+$/gu, ""),
    `${formatDate(date, pattern)}.md`
  );
