// The handlers of what Google's API does not offer: each fails with NeedsAnotherRoute, saying why
// and naming the route planned for it, so a caller learns of the gap instead of meeting silence.
// The wide event names the capability.
//
// A browser route drives Google Calendar's own page through iii's browser worker, in a browser
// profile where the account is signed in to Google. A person signs in there once per account;
// nothing here signs in.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { NeedsAnotherRoute } from "./common.ts";
import {
  changeOwner,
  createAppointmentSchedule,
  createTask,
  emailGuests,
  listRooms,
  listTasks,
  printCalendar,
  proposeTime,
  restoreEvent,
  secretAddress,
  subscribeUrl,
  updateSetting,
} from "./planned-contracts.ts";
import {
  stopChannel,
  watchAcl,
  watchCalendarList,
  watchEvents,
  watchSettings,
} from "./watch-contracts.ts";

const BROWSER =
  "iii's browser worker on Google Calendar's own page, with the account signed in to Google in the browser worker's profile";

// Google pushes each notice, with no body, to a public HTTPS address with a valid certificate
// (https://developers.google.com/workspace/calendar/api/guides/push).
const PUSH =
  "a public HTTPS address for Google's notices: a route of iii's http worker (http::on-request with public_webhook, with the http worker's webhook_listener turned on) published by iii's tunnel worker (tunnel::acquire), which checks each notice's channel token and raises it as a google-calendar event, so observers look again at what changed (events through updated_since, the rest listed whole, later through Google's sync tokens); and, as the tunnel's address can change (tunnel::on-changed with a new generation), every channel watched again at the new one. Or the same through connect once it takes a service's pushes";

const NO_ADDRESS =
  "Google pushes changes only to a public HTTPS address, and none takes them for this worker yet.";

const refuse = <I, O, E>(
  contract: FunctionSpec<I, O, E | NeedsAnotherRoute>,
  capability: string,
  reason: string,
  route: string
) =>
  implement(contract, () =>
    Effect.gen(function* refused() {
      const log = yield* EvlogLogger;
      log.set({ not_offered: capability });
      return yield* new NeedsAnotherRoute({ capability, reason, route });
    })
  );

export const plannedLive = [
  refuse(
    restoreEvent,
    "Restore a deleted event from the bin",
    "Google's API documents no way to take an event back out of Google Calendar's bin. A patch setting its status to confirmed is reported to work, but is not proven here.",
    `a patch to status confirmed once proven on a real account; else ${BROWSER}: Settings > Bin.`
  ),
  refuse(
    proposeTime,
    "Propose a new time to the organizer",
    "Google's API lets a guest answer an invitation but not propose another time.",
    `${BROWSER}: the event's Propose a new time.`
  ),
  refuse(
    changeOwner,
    "Give an event to another person to own",
    "Google's API moves an event between calendars the account can write to (google-calendar::events::move) but does not send another person an ownership transfer.",
    `${BROWSER}: the event's Change owner.`
  ),
  refuse(
    emailGuests,
    "Email an event's guests",
    "Google's Calendar API emails guests only to notify them of a change (sendUpdates), never a message of the caller's own.",
    "the guests' addresses from google-calendar::events::get, sent by a gmail::send still to be added to the gmail worker (with the gmail.send scope), or by iii's email worker (email::send) from an email-worker account set up for the same address."
  ),
  refuse(
    createAppointmentSchedule,
    "Make a booking page (appointment schedule)",
    "Google's API has no appointment schedules; the bookings people make on one arrive as ordinary events, which the agenda reads.",
    `${BROWSER}: Create > Appointment schedule.`
  ),
  refuse(
    updateSetting,
    "Change a Google Calendar setting",
    "Google's API reads the account's settings (google-calendar::settings::list) but cannot change them.",
    `${BROWSER}: Settings.`
  ),
  refuse(
    subscribeUrl,
    "Subscribe to a calendar by its iCal address",
    "Google's API adds Google calendars to the list by id, not one from an iCal address that Google keeps up to date.",
    `${BROWSER}: Other calendars > From URL.`
  ),
  refuse(
    secretAddress,
    "Read a calendar's secret iCal address",
    "Google's API does not give a calendar's secret address; its public one is in google-calendar::calendars::get.",
    `${BROWSER}: the calendar's settings > Integrate calendar.`
  ),
  refuse(
    printCalendar,
    "Print a calendar",
    "Google's API gives events, not the printed page. The events themselves come from google-calendar::agenda.",
    `${BROWSER}: Print, saved as a PDF with browser::pdf.`
  ),
  refuse(
    listRooms,
    "Find a meeting room",
    "Google's API books a room when its address is a guest, but does not list an organization's rooms; that list is the Admin SDK's (resources.calendars), open to administrators.",
    `google-admin with the Admin SDK's room resources and google-calendar::free-busy on their addresses, for administrators; for everyone else, ${BROWSER}: an event's Rooms.`
  ),
  refuse(
    listTasks,
    "See tasks in Google Calendar",
    "Tasks in Google Calendar are Google Tasks, a separate API and scope.",
    "a google-tasks worker on the Google Tasks API (tasks.readonly)."
  ),
  refuse(
    createTask,
    "Add a task in Google Calendar",
    "Tasks in Google Calendar are Google Tasks, a separate API and scope.",
    "a google-tasks worker on the Google Tasks API (tasks)."
  ),
  refuse(watchEvents, "Watch a calendar's events", NO_ADDRESS, `${PUSH}.`),
  refuse(
    watchAcl,
    "Watch who a calendar is shared with",
    NO_ADDRESS,
    `${PUSH}.`
  ),
  refuse(
    watchCalendarList,
    "Watch the account's calendar list",
    NO_ADDRESS,
    `${PUSH}.`
  ),
  refuse(watchSettings, "Watch the account's settings", NO_ADDRESS, `${PUSH}.`),
  refuse(
    stopChannel,
    "Stop a watch channel",
    "No watch channel can be made yet (see the watch functions), so there is none to stop.",
    `channels.stop, once the watch functions are built on ${PUSH}.`
  ),
] as const;
