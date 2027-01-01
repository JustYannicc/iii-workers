import { given } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
// An account's list of calendars: which it has, shows, and in what colour, its default reminders
// and what Google emails about it.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { heldTo } from "./asks.ts";
import { OnOwnersList } from "./common.ts";
import { CalendarEntry, entryOf } from "./google-resources.ts";
import { PRIMARY, V3 } from "./google.ts";
import type { At } from "./google.ts";
import {
  addListEntry,
  describeRemoveListEntry,
  getListEntry,
  removeListEntry,
  updateListEntry,
} from "./list-contracts.ts";
import { service } from "./service.ts";
import { readCalendar } from "./sharing.ts";
import { takesAll } from "./takes.ts";
import { calendarByTools, toolEntryOf } from "./tool-calendars.ts";
import { when } from "./when.ts";
import { isMade } from "./whose.ts";

const entryAt = (id: string): At => ({
  params: { id },
  path: `${V3}/users/me/calendarList/{id}`,
});

const logged = (what: string) =>
  Effect.gen(function* log() {
    (yield* EvlogLogger).set({ calendar_op: what });
  });

const lookOf = (input: {
  color?: string;
  hidden?: boolean;
  selected?: boolean;
  summary_override?: string;
  text_color?: string;
  default_reminders?: readonly { method: string; minutes: number }[];
  email_notifications?: readonly string[];
}) =>
  given({
    backgroundColor: input.color,
    defaultReminders: input.default_reminders,
    notificationSettings:
      input.email_notifications === undefined
        ? undefined
        : {
            notifications: input.email_notifications.map((type) => ({
              method: "email",
              type,
            })),
          },
    foregroundColor:
      input.text_color ?? (input.color === undefined ? undefined : "#000000"),
    hidden: input.hidden,
    selected: input.selected,
    summaryOverride: input.summary_override,
  });

const rgb = (input: { color?: string; text_color?: string }) =>
  input.color === undefined && input.text_color === undefined
    ? undefined
    : true;

const readEntry = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", ...entryAt(id) })
    .pipe(service.as(CalendarEntry));

export const getListEntryLive = implement(getListEntry, (input) =>
  byRoute({
    api: () =>
      readEntry(input.account, input.calendar_id ?? PRIMARY).pipe(
        Effect.map(entryOf)
      ),
    tools: () =>
      calendarByTools(input.account, input.calendar_id ?? PRIMARY).pipe(
        Effect.map(toolEntryOf)
      ),
  }).pipe(onItsWay(service, input.account))
);

/** How the list shows it, in the fields that set it; no name of the account's own when it has none. */
const lookNow = (now: CalendarEntry) => {
  const { default_reminders, email_notifications, hidden, selected } =
    entryOf(now);
  return {
    ...given({
      color: now.backgroundColor,
      summary_override: now.summaryOverride,
      text_color: now.foregroundColor,
    }),
    default_reminders,
    email_notifications,
    hidden,
    selected,
  };
};

/** What the change replaces of the entry; nothing for a field it does not give. */
const replaced = (
  now: CalendarEntry,
  input: typeof updateListEntry.input.Type
) => {
  const shown = entryOf(now);
  // A new background sets the text's colour too.
  const recoloured = input.color ?? input.text_color;
  return given({
    color: when(recoloured !== undefined, now.backgroundColor),
    default_reminders: when(
      input.default_reminders !== undefined,
      shown.default_reminders
    ),
    email_notifications: when(
      input.email_notifications !== undefined,
      shown.email_notifications
    ),
    hidden: when(input.hidden !== undefined, shown.hidden),
    selected: when(input.selected !== undefined, shown.selected),
    summary_override: when(
      input.summary_override !== undefined,
      now.summaryOverride ?? ""
    ),
    text_color: when(recoloured !== undefined, now.foregroundColor),
  });
};

export const addListEntryLive = implement(addListEntry, (input) =>
  takesAll(addListEntry, input).pipe(
    Effect.andThen(logged("list-add")),
    Effect.andThen(
      service.send({
        account: input.account,
        body: { id: input.calendar_id, ...lookOf(input) },
        method: "POST",
        path: `${V3}/users/me/calendarList`,
        // Colours as #rrggbb; Google keeps them and sets colorId to the nearest of its own.
        query: { colorRgbFormat: rgb(input) },
      })
    ),
    service.as(CalendarEntry),
    Effect.map(entryOf)
  )
);

export const updateListEntryLive = implement(updateListEntry, (input) =>
  Effect.gen(function* update() {
    yield* takesAll(updateListEntry, input);
    yield* logged("list-update");
    const { account, calendar_id } = input;
    const now = yield* readEntry(account, calendar_id);
    const changed = yield* service
      .send({
        account,
        body: lookOf(input),
        method: "PATCH",
        ...entryAt(calendar_id),
        query: { colorRgbFormat: rgb(input) },
      })
      .pipe(service.as(CalendarEntry), Effect.map(entryOf));
    const before = replaced(now, input);
    return Object.keys(before).length === 0 ? changed : { ...changed, before };
  })
);

/** Whether the calendar is the account's own, as far as Google says. */
const isOwn = Effect.fnUntraced(function* isOwn(
  account: string | undefined,
  { accessRole, dataOwner, id, primary }: CalendarEntry
) {
  if (primary === true) {
    return true;
  }
  // The one owner of its data always has the role of an owner, which others can have as well
  // (https://developers.google.com/workspace/calendar/docs/release-notes).
  if (accessRole !== "owner") {
    return false;
  }
  if (dataOwner === undefined) {
    // One somebody made always has an owner; a primary one is of whoever has its address.
    return isMade(id);
  }
  const { id: address } = yield* readCalendar(account, PRIMARY);
  return address.toLowerCase() === dataOwner.toLowerCase();
});

export const removeListEntryLive = implement(removeListEntry, (input) =>
  Effect.gen(function* removing() {
    yield* requirePersonApproval(removeListEntry);
    yield* logged("list-remove");
    const { account, calendar_id, name_now } = input;
    const now = yield* readEntry(account, calendar_id);
    yield* heldTo("calendar", "other_name", entryOf(now).summary === name_now);
    if (yield* isOwn(account, now)) {
      return yield* new OnOwnersList({ function_id: updateListEntry.id });
    }
    yield* service.send({ account, method: "DELETE", ...entryAt(calendar_id) });
    return { before: lookNow(now), calendar_id };
  })
);

export const describeRemoveListEntryLive = implementDescription(
  describeRemoveListEntry,
  describeRemoveListEntry.line
);
