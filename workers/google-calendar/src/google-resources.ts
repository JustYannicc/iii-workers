/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What Google Calendar answers about an account's calendar list, calendars themselves, their sharing rules, colours and
// settings: the parts this worker reads.
import { Schema } from "effect";

import { Notification, Reminder } from "./calendar-shapes.ts";
import type { ApiListEntry } from "./calendar-shapes.ts";

const isReminder = Schema.is(Reminder);
const isNotification = Schema.is(Notification);

// https://developers.google.com/workspace/calendar/api/v3/reference/calendars#resource
export const GoogleCalendar = Schema.Struct({
  dataOwner: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  id: Schema.String,
  labelProperties: Schema.optionalKey(
    Schema.Struct({
      eventLabels: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            backgroundColor: Schema.String,
            id: Schema.String,
            name: Schema.optionalKey(Schema.String),
          })
        )
      ),
    })
  ),
  location: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
  workingHours: Schema.optionalKey(
    Schema.Struct({
      availableTimes: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            dayOfWeek: Schema.String,
            periodEnd: Schema.Int,
            periodStart: Schema.Int,
          })
        )
      ),
      workingHoursEnabled: Schema.optionalKey(Schema.Boolean),
    })
  ),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/acl#resource
export const GoogleRule = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  scope: Schema.Struct({
    type: Schema.String,
    value: Schema.optionalKey(Schema.String),
  }),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/acl/list#response
export const RuleList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(GoogleRule)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

const ColorMap = Schema.Record(
  Schema.String,
  Schema.Struct({ background: Schema.String, foreground: Schema.String })
);

// https://developers.google.com/workspace/calendar/api/v3/reference/colors#resource
export const Colors = Schema.Struct({
  calendar: Schema.optionalKey(ColorMap),
  event: Schema.optionalKey(ColorMap),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/settings#resource
export const GoogleSetting = Schema.Struct({
  id: Schema.String,
  value: Schema.String,
});

// https://developers.google.com/workspace/calendar/api/v3/reference/settings/list#response
export const SettingList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(GoogleSetting)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/calendarList#resource
export const CalendarEntry = Schema.Struct({
  accessRole: Schema.String,
  backgroundColor: Schema.optionalKey(Schema.String),
  // Of a calendar somebody made; a person's own primary one says none.
  dataOwner: Schema.optionalKey(Schema.String),
  defaultReminders: Schema.optionalKey(
    Schema.Array(Schema.Struct({ method: Schema.String, minutes: Schema.Int }))
  ),
  foregroundColor: Schema.optionalKey(Schema.String),
  hidden: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  notificationSettings: Schema.optionalKey(
    Schema.Struct({
      notifications: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ method: Schema.String, type: Schema.String })
        )
      ),
    })
  ),
  primary: Schema.optionalKey(Schema.Boolean),
  selected: Schema.optionalKey(Schema.Boolean),
  summary: Schema.optionalKey(Schema.String),
  summaryOverride: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});
export type CalendarEntry = typeof CalendarEntry.Type;

// https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list#response
export const CalendarList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(CalendarEntry)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

/** A calendar list entry as the functions answer it. */
export const entryOf = (entry: CalendarEntry): typeof ApiListEntry.Type => ({
  access_role: entry.accessRole,
  calendar_name: entry.summary ?? entry.id,
  color: entry.backgroundColor ?? null,
  default_reminders: (entry.defaultReminders ?? []).flatMap((each) =>
    isReminder(each) ? [each] : []
  ),
  email_notifications: (
    entry.notificationSettings?.notifications ?? []
  ).flatMap((each) => (isNotification(each.type) ? [each.type] : [])),
  hidden: entry.hidden ?? false,
  id: entry.id,
  primary: entry.primary ?? false,
  selected: entry.selected ?? false,
  summary: entry.summaryOverride ?? entry.summary ?? entry.id,
  time_zone: entry.timeZone ?? null,
});
