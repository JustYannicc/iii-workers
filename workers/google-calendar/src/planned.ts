// What a person can do in Google Calendar that Google's API does not offer and no route reaches
// yet. Each is a function that refuses with NeedsAnotherRoute, naming what is missing and the
// planned route, so a caller sees the gap rather than nothing.
//
// The browser routes drive Google Calendar's own page through iii's browser worker, in a browser
// profile where the account is signed in to Google. That sign-in is a person's to make, once per
// account, in that profile; nothing here signs in.
import { Effect, Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction, implement } from "iii-effect";

import { account, calendarId, Failure, NeedsAnotherRoute } from "./common.ts";

const BROWSER =
  "iii's browser worker on Google Calendar's own page, in a browser profile where the account is signed in to Google";

interface Gap {
  readonly id: string;
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
  readonly writes: boolean;
  readonly fields?: Readonly<Record<string, Schema.Top>>;
}

const restoreEventGap: Gap = {
  capability: "Restore a deleted event from the bin",
  fields: { calendar_id: calendarId, id: Schema.String },
  id: "google-calendar::events::restore",
  reason:
    "Google's API deletes events but does not take them back out of Google Calendar's bin.",
  route: `${BROWSER} (Settings, Bin)`,
  writes: true,
};
const proposeTimeGap: Gap = {
  capability: "Propose a new time to the organizer",
  fields: {
    calendar_id: calendarId,
    id: Schema.String,
    start: Schema.String,
    end: Schema.String,
  },
  id: "google-calendar::events::propose-time",
  reason:
    "Google's API lets a guest answer an invitation but not propose another time.",
  route: `${BROWSER} (the event's Propose a new time)`,
  writes: true,
};
const changeOwnerGap: Gap = {
  capability: "Give an event to another person to own",
  fields: {
    calendar_id: calendarId,
    id: Schema.String,
    new_owner: Schema.String,
  },
  id: "google-calendar::events::change-owner",
  reason:
    "Google's API moves an event between calendars the account can write to (google-calendar::events::move) but does not send another person an ownership transfer.",
  route: `${BROWSER} (the event's Change owner)`,
  writes: true,
};
const createAppointmentScheduleGap: Gap = {
  capability: "Make a booking page (appointment schedule)",
  fields: { summary: Schema.String },
  id: "google-calendar::appointment-schedules::create",
  reason:
    "Google's API has no appointment schedules; the bookings people make on one arrive as ordinary events, which the agenda reads.",
  route: `${BROWSER} (Create, Appointment schedule)`,
  writes: true,
};
const updateSettingGap: Gap = {
  capability: "Change a Google Calendar setting",
  fields: { id: Schema.String, value: Schema.String },
  id: "google-calendar::settings::update",
  reason:
    "Google's API reads the account's settings (google-calendar::settings::list) but cannot change them. Working hours and a calendar's notifications and default reminders it can change: google-calendar::calendars::update and google-calendar::calendar-list::update.",
  route: `${BROWSER} (Settings)`,
  writes: true,
};
const subscribeUrlGap: Gap = {
  capability: "Subscribe to a calendar by its iCal address",
  fields: { url: Schema.String },
  id: "google-calendar::calendar-list::subscribe-url",
  reason:
    "Google's API adds Google calendars to the list by id, not one from an iCal address that Google keeps up to date. A copy at one moment is google-calendar::events::import-ics.",
  route: `${BROWSER} (Other calendars, From URL)`,
  writes: true,
};
const secretAddressGap: Gap = {
  capability: "Read a calendar's secret iCal address",
  fields: { calendar_id: calendarId },
  id: "google-calendar::calendars::secret-address",
  reason:
    "Google's API does not give a calendar's secret address; its public one is in google-calendar::calendars::get.",
  route: `${BROWSER} (the calendar's settings, Integrate calendar)`,
  writes: false,
};
const listRoomsGap: Gap = {
  capability: "Find a meeting room",
  fields: { building_id: Schema.String },
  id: "google-calendar::rooms::list",
  reason:
    "Google's API books a room when its address is a guest, but does not list an organization's rooms; that list is the Admin SDK's (resources.calendars), open to administrators.",
  route:
    "google-admin with the Admin SDK's room resources, for administrators; for everyone else, " +
    `${BROWSER} (an event's Rooms)`,
  writes: false,
};
const listTasksGap: Gap = {
  capability: "See tasks in Google Calendar",
  fields: {},
  id: "google-calendar::tasks::list",
  reason:
    "Tasks in Google Calendar are Google Tasks, a separate API and scope.",
  route: "a google-tasks worker on the Google Tasks API (tasks.readonly)",
  writes: false,
};
const createTaskGap: Gap = {
  capability: "Add a task in Google Calendar",
  fields: { title: Schema.String, due: Schema.String },
  id: "google-calendar::tasks::create",
  reason:
    "Tasks in Google Calendar are Google Tasks, a separate API and scope.",
  route: "a google-tasks worker on the Google Tasks API (tasks)",
  writes: true,
};
const createBirthdayGap: Gap = {
  capability: "Add a birthday",
  fields: { name: Schema.String, date: Schema.String },
  id: "google-calendar::birthdays::create",
  reason:
    "Google Calendar shows birthdays from Google Contacts; its API makes a birthday event only from a contact, so adding one is setting a contact's birthday.",
  route:
    "google-contacts, setting the contact's birthday (people.updateContact)",
  writes: true,
};

const refusing = (gap: Gap) => {
  const contract = defineFunction({
    ...(gap.writes ? writes : reads),
    description: `${gap.capability}. Not reachable yet: it fails with NeedsAnotherRoute, which says why and the planned route (${gap.route}).`,
    error: Schema.Union([Failure, NeedsAnotherRoute]),
    id: gap.id,
    input: Schema.Struct({
      account,
      ...Object.fromEntries(
        Object.entries(gap.fields ?? {}).map(([name, schema]) => [
          name,
          Schema.optionalKey(schema),
        ])
      ),
    }),
    output: Schema.Struct({}),
  });
  const live = implement(contract, () =>
    Effect.fail(
      new NeedsAnotherRoute({
        capability: gap.capability,
        reason: gap.reason,
        route: gap.route,
      })
    )
  );
  return { contract, live };
};

const restoreEventRefusal = refusing(restoreEventGap);
const proposeTimeRefusal = refusing(proposeTimeGap);
const changeOwnerRefusal = refusing(changeOwnerGap);
const createAppointmentScheduleRefusal = refusing(createAppointmentScheduleGap);
const updateSettingRefusal = refusing(updateSettingGap);
const subscribeUrlRefusal = refusing(subscribeUrlGap);
const secretAddressRefusal = refusing(secretAddressGap);
const listRoomsRefusal = refusing(listRoomsGap);
const listTasksRefusal = refusing(listTasksGap);
const createTaskRefusal = refusing(createTaskGap);
const createBirthdayRefusal = refusing(createBirthdayGap);

export const restoreEvent = restoreEventRefusal.contract;
export const proposeTime = proposeTimeRefusal.contract;
export const changeOwner = changeOwnerRefusal.contract;
export const createAppointmentSchedule =
  createAppointmentScheduleRefusal.contract;
export const updateSetting = updateSettingRefusal.contract;
export const subscribeUrl = subscribeUrlRefusal.contract;
export const secretAddress = secretAddressRefusal.contract;
export const listRooms = listRoomsRefusal.contract;
export const listTasks = listTasksRefusal.contract;
export const createTask = createTaskRefusal.contract;
export const createBirthday = createBirthdayRefusal.contract;

/** Every planned capability, refusing with its reason. */
export const plannedLive = [
  restoreEventRefusal.live,
  proposeTimeRefusal.live,
  changeOwnerRefusal.live,
  createAppointmentScheduleRefusal.live,
  updateSettingRefusal.live,
  subscribeUrlRefusal.live,
  secretAddressRefusal.live,
  listRoomsRefusal.live,
  listTasksRefusal.live,
  createTaskRefusal.live,
  createBirthdayRefusal.live,
] as const;
