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
import { implementDescription, refusing } from "person-approval";

import { NeedsAnotherRoute } from "./common.ts";
import {
  changeOwner,
  createAppointmentSchedule,
  createTask,
  describeChangeOwner,
  describeCreateAppointmentSchedule,
  describeEmailGuests,
  describeProposeTime,
  describeRestoreEvent,
  describeSubscribeUrl,
  emailGuests,
  proposeTime,
  restoreEvent,
  subscribeUrl,
  updateSetting,
} from "./planned-contracts.ts";
import {
  listRooms,
  listTasks,
  printCalendar,
  secretAddress,
} from "./planned-read-contracts.ts";
import { spanOf } from "./span.ts";
import {
  NO_ADDRESS,
  stopChannel,
  watchAcl,
  watchCalendarList,
  watchEvents,
  watchSettings,
} from "./watch-contracts.ts";
import { lineFor, quoted, whole } from "./words.ts";

const BROWSER =
  "iii's browser worker on Google Calendar's own page, with the account signed in to Google in the browser worker's profile";

// Google pushes each notice, with no body, to a public HTTPS address with a valid certificate
// (https://developers.google.com/workspace/calendar/api/guides/push).
const PUSH =
  "a public HTTPS address for Google's notices: a route of iii's http worker (http::on-request with public_webhook, with the http worker's webhook_listener turned on) published by iii's tunnel worker (tunnel::acquire), which checks each notice's channel token and raises it as a google-calendar event, so observers look again at what changed (events through updated_since, the rest listed whole, later through Google's sync tokens); and, as the tunnel's address can change (tunnel::on-changed with a new generation), every channel watched again at the new one. Or the same through connect once it takes a service's pushes";

/** A read has nothing to say it refuses with but its failure. */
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

const restoreEventLive = implement(
  restoreEvent,
  refusing(
    restoreEvent,
    () =>
      new NeedsAnotherRoute({
        capability: "Restore a deleted event from the bin",
        reason:
          "Google's API documents no way to take an event back out of Google Calendar's bin. A patch setting its status to confirmed is reported to work, but is not proven here.",
        route: `a patch to status confirmed once proven on a real account; else ${BROWSER}: Settings > Bin.`,
      })
  )
);
const proposeTimeLive = implement(
  proposeTime,
  refusing(
    proposeTime,
    () =>
      new NeedsAnotherRoute({
        capability: "Propose a new time to the organizer",
        reason:
          "Google's API lets a guest answer an invitation but not propose another time.",
        route: `${BROWSER}: the event's Propose a new time.`,
      })
  )
);
const changeOwnerLive = implement(
  changeOwner,
  refusing(
    changeOwner,
    () =>
      new NeedsAnotherRoute({
        capability: "Give an event to another person to own",
        reason:
          "Google's API moves an event between calendars the account can write to (google-calendar::events::move) but does not send another person an ownership transfer.",
        route: `${BROWSER}: the event's Change owner.`,
      })
  )
);
const emailGuestsLive = implement(
  emailGuests,
  refusing(
    emailGuests,
    () =>
      new NeedsAnotherRoute({
        capability: "Email an event's guests",
        reason:
          "Google's Calendar API emails guests only to notify them of a change (sendUpdates), never a message of the caller's own.",
        route:
          "the guests' addresses from google-calendar::events::get, sent by a gmail::send still to be added to the gmail worker, or by iii's email worker (email::send) from an email-worker account set up for the same address.",
      })
  )
);
const createAppointmentScheduleLive = implement(
  createAppointmentSchedule,
  refusing(
    createAppointmentSchedule,
    () =>
      new NeedsAnotherRoute({
        capability: "Make a booking page (appointment schedule)",
        reason:
          "Google's API has no appointment schedules; the bookings people make on one arrive as ordinary events, which the agenda reads.",
        route: `${BROWSER}: Create > Appointment schedule.`,
      })
  )
);
const updateSettingLive = implement(
  updateSetting,
  refusing(
    updateSetting,
    () =>
      new NeedsAnotherRoute({
        capability: "Change a Google Calendar setting",
        reason:
          "Google's API reads the account's settings (google-calendar::settings::list) but cannot change them.",
        route: `${BROWSER}: Settings.`,
      })
  )
);
const subscribeUrlLive = implement(
  subscribeUrl,
  refusing(
    subscribeUrl,
    () =>
      new NeedsAnotherRoute({
        capability: "Subscribe to a calendar by its iCal address",
        reason:
          "Google's API adds Google calendars to the list by id, not one from an iCal address that Google keeps up to date.",
        route: `${BROWSER}: Other calendars > From URL.`,
      })
  )
);
const secretAddressLive = refuse(
  secretAddress,
  "Read a calendar's secret iCal address",
  "Google's API does not give a calendar's secret address; its public one is in google-calendar::calendars::get.",
  `${BROWSER}: the calendar's settings > Integrate calendar.`
);
const printCalendarLive = refuse(
  printCalendar,
  "Print a calendar",
  "Google's API gives events, not the printed page. The events themselves come from google-calendar::agenda.",
  `${BROWSER}: Print, saved as a PDF with browser::pdf.`
);
const listRoomsLive = refuse(
  listRooms,
  "Find a meeting room",
  "Google's API books a room when its address is a guest, but does not list an organization's rooms; that list is the Admin SDK's (resources.calendars), open to administrators.",
  `google-admin with the Admin SDK's room resources and google-calendar::free-busy on their addresses, for administrators; for everyone else, ${BROWSER}: an event's Rooms.`
);
const listTasksLive = refuse(
  listTasks,
  "See tasks in Google Calendar",
  "Tasks in Google Calendar are Google Tasks, a separate API and scope.",
  "a google-tasks worker on the Google Tasks API (tasks.readonly)."
);
const createTaskLive = implement(
  createTask,
  refusing(
    createTask,
    () =>
      new NeedsAnotherRoute({
        capability: "Add a task in Google Calendar",
        reason:
          "Tasks in Google Calendar are Google Tasks, a separate API and scope.",
        route: "a google-tasks worker on the Google Tasks API (tasks).",
      })
  )
);
const watchEventsLive = implement(
  watchEvents,
  refusing(
    watchEvents,
    () =>
      new NeedsAnotherRoute({
        capability: "Watch a calendar's events",
        reason: NO_ADDRESS,
        route: `${PUSH}.`,
      })
  )
);
const watchAclLive = implement(
  watchAcl,
  refusing(
    watchAcl,
    () =>
      new NeedsAnotherRoute({
        capability: "Watch who a calendar is shared with",
        reason: NO_ADDRESS,
        route: `${PUSH}.`,
      })
  )
);
const watchCalendarListLive = implement(
  watchCalendarList,
  refusing(
    watchCalendarList,
    () =>
      new NeedsAnotherRoute({
        capability: "Watch the account's calendar list",
        reason: NO_ADDRESS,
        route: `${PUSH}.`,
      })
  )
);
const watchSettingsLive = implement(
  watchSettings,
  refusing(
    watchSettings,
    () =>
      new NeedsAnotherRoute({
        capability: "Watch the account's settings",
        reason: NO_ADDRESS,
        route: `${PUSH}.`,
      })
  )
);
const stopChannelLive = implement(
  stopChannel,
  refusing(
    stopChannel,
    () =>
      new NeedsAnotherRoute({
        capability: "Stop a watch channel",
        reason:
          "No watch channel can be made yet (see the watch functions), so there is none to stop.",
        route: `channels.stop, once the watch functions are built on ${PUSH}.`,
      })
  )
);
const line = (account: string | undefined, says: string) =>
  lineFor({ account, says: () => says });

const describeRestoreEventLive = implementDescription(
  describeRestoreEvent,
  ({ account, id }: typeof restoreEvent.input.Type) =>
    line(
      account,
      `Take the event ${whole(id)} back out of the bin, for its guests too`
    )
);
const describeProposeTimeLive = implementDescription(
  describeProposeTime,
  ({ account, id, ...times }: typeof proposeTime.input.Type) =>
    line(
      account,
      `Propose to the organizer of the event ${whole(id)} another time: ${spanOf(times)}`
    )
);
const describeChangeOwnerLive = implementDescription(
  describeChangeOwner,
  ({ account, id, new_owner }: typeof changeOwner.input.Type) =>
    line(
      account,
      `Ask ${whole(new_owner)} to take over the event ${whole(id)}: Google emails them`
    )
);
const describeEmailGuestsLive = implementDescription(
  describeEmailGuests,
  ({ account, body, id }: typeof emailGuests.input.Type) =>
    lineFor({
      account,
      says: ({ most }) =>
        `Email the guests of the event ${whole(id)}: ${quoted(body, most)}`,
    })
);
const describeCreateAppointmentScheduleLive = implementDescription(
  describeCreateAppointmentSchedule,
  ({ account, summary }: typeof createAppointmentSchedule.input.Type) =>
    lineFor({
      account,
      says: ({ most }) =>
        `Make the booking page ${quoted(summary, most)}: whoever has its link sees free times and can book`,
    })
);
const describeSubscribeUrlLive = implementDescription(
  describeSubscribeUrl,
  ({ account, url }: typeof subscribeUrl.input.Type) =>
    line(
      account,
      `Have Google fetch the calendar at ${whole(url)} from now on: whoever runs that address sees it`
    )
);

export const plannedLive = [
  restoreEventLive,
  proposeTimeLive,
  changeOwnerLive,
  emailGuestsLive,
  createAppointmentScheduleLive,
  updateSettingLive,
  subscribeUrlLive,
  secretAddressLive,
  printCalendarLive,
  listRoomsLive,
  listTasksLive,
  createTaskLive,
  watchEventsLive,
  watchAclLive,
  watchCalendarListLive,
  watchSettingsLive,
  stopChannelLive,
  describeRestoreEventLive,
  describeProposeTimeLive,
  describeChangeOwnerLive,
  describeEmailGuestsLive,
  describeCreateAppointmentScheduleLive,
  describeSubscribeUrlLive,
] as const;
