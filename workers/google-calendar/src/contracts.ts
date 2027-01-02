/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used, and
// the functions that read across accounts ask every connected one. The functions on one event,
// on calendars and on sharing are in their own files and exported from here.
import { Schema } from "effect";
import { Missed, reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

import { Calendar } from "./calendar-shapes.ts";
import { ToolReadFailure, account, BadTimes, Failure } from "./common.ts";
import {
  AgendaEvent,
  CalendarId,
  Instant,
  Interval,
  MissedCalendar,
  TimeZone,
} from "./shapes.ts";

export {
  AlreadyThere,
  OnOwnersList,
  BadTimes,
  CannotTellUid,
  CannotTellVersion,
  ChangedMeanwhile,
  EventCancelled,
  Failure,
  FieldNotTaken,
  NeedsAnotherRoute,
  NotInvited,
  ServiceRefused,
  SomebodyElsesPrimary,
  UnexpectedAnswer,
} from "./common.ts";
export {
  deleteRule,
  describeDeleteRule,
  describeShare,
  describeUpdateRule,
  getColors,
  getRule,
  getSetting,
  listRules,
  listSettings,
  shareCalendar,
  updateRule,
} from "./access-contracts.ts";
export {
  clearCalendar,
  createCalendar,
  deleteCalendar,
  describeClearCalendar,
  describeDeleteCalendar,
  describeTransferCalendar,
  describeUpdateCalendarAny,
  getCalendar,
  transferCalendar,
  updateAnyCalendar,
  updateCalendar,
} from "./calendar-contracts.ts";
export {
  deleteEvent,
  duplicateEvent,
  moveEvent,
} from "./event-action-contracts.ts";
export { AsksFirst, NotWhatWasApproved } from "./asks.ts";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  addListEntry,
  describeRemoveListEntry,
  getListEntry,
  removeListEntry,
  updateListEntry,
} from "./list-contracts.ts";
export {
  createAnyEvent,
  deleteAnyEvent,
  describeCreateAny,
  describeDeleteAny,
  describeDuplicateAny,
  describeMoveAny,
  describeQuickAdd,
  describeRespond,
  describeUpdateAny,
  duplicateAnyEvent,
  moveAnyEvent,
  quickAdd,
  respond,
  updateAnyEvent,
} from "./event-asks-contracts.ts";
export { getEvent, listEvents, listInstances } from "./event-read-contracts.ts";
export {
  listRooms,
  listTasks,
  printCalendar,
  secretAddress,
} from "./planned-read-contracts.ts";
export { createEvent, importEvent, updateEvent } from "./event-contracts.ts";
export {
  createBirthday,
  createDecliningFocusTime,
  createFocusTime,
  createOutOfOffice,
  describeDecliningFocusTime,
  describeOutOfOffice,
  describeWorkingLocation,
  setWorkingLocation,
} from "./special-contracts.ts";
export {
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
export { exportCalendar, importIcs } from "./route-contracts.ts";
export {
  EventChange,
  eventChanged,
  stopChannel,
  watchAcl,
  watchCalendarList,
  watchEvents,
  watchSettings,
} from "./watch-contracts.ts";
export {
  eventEvent,
  EventState,
  eventWatchStatus,
  lookAtEvents,
  unwatchEvent,
  WatchedEvent,
  watchEvent,
} from "./event-watch-one-contracts.ts";
// What callers read in the answers, from one import.
export {
  AgendaEvent,
  Attendee,
  CalendarId,
  Event,
  Response,
  When,
} from "./shapes.ts";
export {
  AclRule,
  Calendar,
  CalendarInfo,
  ListEntry,
} from "./calendar-shapes.ts";

const range = {
  days: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 366, minimum: 1 })).annotate({
      description:
        "How many days from `from` to look at when `to` is not given; the agendaDays setting unless given.",
    })
  ),
  from: Schema.optionalKey(
    Instant.annotate({ description: "Where to start; now unless given." })
  ),
  to: Schema.optionalKey(
    Instant.annotate({
      description: "Where to end; `from` plus `days` unless given.",
    })
  ),
};

export const agenda = defineFunction({
  title: "Show what's coming up",
  ...reads,
  description:
    "Lists events between two times (now to the agendaDays setting unless given) from shown calendars of every connected Google account or the one named, sorted by start. When Google's tools cannot tell which are shown, it reads up to 25 listed calendars across those accounts. Repeating events come as their single occurrences.",
  error: Schema.Union([ToolReadFailure, BadTimes]),
  id: "google-calendar::agenda",
  input: Schema.Struct({
    account,
    calendar_ids: Schema.optionalKey(
      Schema.Array(CalendarId)
        .check(Schema.isMinLength(1), Schema.isMaxLength(50))
        .annotate({
          description:
            "Read only these calendars, in each account asked, in place of the ones shown or listed.",
        })
    ),
    ...range,
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only events with these words in their title, description, location or guests.",
      })
    ),
    time_zone: Schema.optionalKey(
      TimeZone.annotate({
        description:
          "Write times in this time zone; each calendar's own unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    events: Schema.Array(AgendaEvent).annotate({
      description:
        "By when they start, whatever the time zones of their calendars; an all-day event starts at midnight in its calendar's time zone (or time_zone's), before timed events starting then. Every event carries its account and calendar.",
    }),
    missed: Schema.Array(Missed).annotate({
      description: "Accounts that could not be asked, and why.",
    }),
    missed_calendars: Schema.Array(MissedCalendar),
    ticks_unknown: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Google did not say which calendars are ticked. The agenda may include calendars the person has hidden.",
      })
    ),
    more_calendars: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "The automatic agenda left calendars out. Give calendar_ids to choose which ones to read.",
      })
    ),
    truncated: Schema.Boolean.annotate({
      description:
        "There are more events or calendars. Narrow the range or choose calendar_ids.",
    }),
  }),
});

export const listCalendars = defineFunction({
  title: "List calendars",
  ...reads,
  description:
    "Lists the calendars in Google Calendar of every connected Google account, or the one named, with their ids, time zones and any known list settings. Null means unknown.",
  error: ToolReadFailure,
  id: "google-calendar::calendars::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    calendars: Schema.Array(Calendar),
    truncated: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description: "Google offered more calendars after ten pages.",
      })
    ),
    missed: Schema.Array(Missed),
  }),
});

export const freeBusy = defineFunction({
  title: "See when someone is busy",
  ...reads,
  description:
    "When a person is busy between two times (now to the agendaDays setting unless given), across every connected Google account or the one named: the busy intervals of all of them merged, and each account's own. Event titles are not read.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::free-busy",
  input: Schema.Struct({
    account,
    calendar_ids: Schema.optionalKey(
      Schema.Array(CalendarId)
        .check(Schema.isMinLength(1), Schema.isMaxLength(50))
        .annotate({
          description:
            "Calendars to ask, in each account asked, such as a colleague's address; each account's primary unless given.",
        })
    ),
    ...range,
  }),
  output: Schema.Struct({
    accounts: Schema.Array(
      Schema.Struct({
        account: Schema.String,
        calendars: Schema.Array(
          Schema.Struct({
            busy: Schema.Array(Interval),
            calendar_id: Schema.String,
            errors: Schema.Array(Schema.String).annotate({
              description:
                "Why Google could not say, such as notFound; when not empty the calendar's busy list is not to be trusted.",
            }),
          })
        ),
      })
    ),
    busy: Schema.Array(Interval).annotate({
      description:
        "Every busy interval of every calendar Google could read, overlapping ones merged, in UTC, by start. A calendar with errors and an account in missed are left out: check complete before reading a gap as free.",
    }),
    complete: Schema.Boolean.annotate({
      description:
        "Every calendar asked was read. When false, a calendar in accounts has errors or an account is in missed, and its busy times are not in busy: a gap is not proof of free time.",
    }),
    from: Schema.String,
    missed: Schema.Array(Missed),
    to: Schema.String,
  }),
});

/** Deletes what the watch keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("google-calendar");
