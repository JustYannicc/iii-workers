// Google lists the calendars an account owns or subscribes to. Its tools
// leave the person's display settings and permissions out of every row.
import { Effect, Schema } from "effect";

import type { ListEntry } from "./calendar-shapes.ts";
import { CalendarId, Email } from "./shapes.ts";
import { calendarTools, unreadable, unsupported } from "./tools.ts";

const isAddress = Schema.is(Email);
const ToolCalendar = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  id: CalendarId.check(Schema.makeFilter(isAddress)),
  summary: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});

const Calendars = Schema.Struct({
  calendars: Schema.Array(ToolCalendar),
  nextPageToken: Schema.optionalKey(Schema.String),
});

export const toolEntryOf = (entry: typeof ToolCalendar.Type): ListEntry => ({
  access_role: null,
  calendar_name: entry.summary ?? null,
  color: null,
  default_reminders: null,
  email_notifications: null,
  hidden: null,
  id: entry.id,
  primary: null,
  selected: null,
  summary: entry.summary ?? null,
  time_zone: entry.timeZone ?? null,
});

const PAGE = 250;
const MOST_PAGES = 10;

export const calendarsByTools = (
  account: string | undefined,
  { id, most }: { id?: string; most?: number } = {}
) =>
  Effect.gen(function* listCalendars() {
    const entries: (typeof ToolCalendar.Type)[] = [];
    let pageToken = "";
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const list: typeof Calendars.Type = yield* calendarTools.callTool(
        "list_calendars",
        {
          account,
          arguments: { pageSize: PAGE, ...(pageToken !== "" && { pageToken }) },
        },
        Calendars
      );
      entries.push(...list.calendars);
      pageToken = list.nextPageToken ?? "";
      if (
        pageToken === "" ||
        (most !== undefined && entries.length >= most) ||
        (id !== undefined && list.calendars.some((each) => each.id === id))
      ) {
        break;
      }
    }
    return {
      entries: entries.slice(0, most),
      truncated:
        pageToken !== "" || (most !== undefined && entries.length > most),
    };
  });

/** The tool has no primary flag. The list order cannot identify the account's own calendar. */
export const calendarByTools = (account: string | undefined, id: string) =>
  Effect.gen(function* findCalendar() {
    if (!isAddress(id)) {
      return yield* unsupported(
        "Give calendar_id as an address. Google’s tools do not identify the primary calendar in the list."
      );
    }
    const { entries, truncated } = yield* calendarsByTools(account, { id });
    const found = entries.find((each) => each.id === id);
    if (found !== undefined) {
      return found;
    }
    if (truncated) {
      return yield* unreadable();
    }
    return yield* unsupported(
      "Google’s tools only list calendars this account owns or subscribes to. That calendar was not listed."
    );
  });
