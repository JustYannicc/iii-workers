---
name: google-calendar
description: >-
  A person's Google Calendar across every connected Google account: the agenda, when they are busy, events with their recurrence, creating, rescheduling and deleting the person's own events, and, once they approve it, inviting guests, answering invitations and sharing calendars; and it tells automations when an event is created, changed or cancelled. Use it to brief a person on their day, find a time to meet, change what is in their calendar, or start an automation from a change to it.
---

# google-calendar

This worker is Google Calendar. Each function acts in Google accounts a person connected by signing in through `connect`; the worker holds no token. A person can connect several Google accounts and name each, such as `personal` and `work`. The agenda, the calendars and busy times ask every connected account at once when no `account` is named, so one call answers "what is on today" across work and personal life; the accounts that could not be asked are listed in `missed`, with a sign-in link when a person has to act.

It needs `connect` running on the same engine and a Google account with Calendar turned on.

## When to Use

- For today or this week, call `google-calendar::agenda` with `from` and `to` at the person's local day boundaries, each with its offset. Leave out `calendar_ids` unless the person picked calendars.
- For "which calendars do I have", use `google-calendar::calendars::list`. Use the returned address as `calendar_id` for `google-calendar::calendar-list::get` or `google-calendar::calendars::get` on Google's tools.
- An automation briefs a person on their day: `google-calendar::agenda`; each event says its account, calendar, whether it is all-day, and how the person answered.
- Finding a time to meet: `google-calendar::free-busy` across every account, then pick a gap in `busy`. Give a colleague's address in `calendar_ids` to see theirs where the account may; when `complete` is false a calendar or an account in `missed` could not be read, and a gap is not proof of free time.
- A person asks to put something in their calendar: `google-calendar::events::create`. A local time such as `2026-12-09T10:00` is taken in the calendar's time zone; a day such as `2026-12-09` makes an all-day event; `meet` adds a Google Meet link. With guests: `google-calendar::events::create-any`.
- A person accepts or declines an invitation: `google-calendar::events::respond` with the event id from the agenda and its `calendar_id`; asks the person. That answers one occurrence; to answer a whole repeating series, pass its `recurring_event_id` as the id.
- A person moves or renames an event or makes it repeat: `google-calendar::events::update` with only what changes, or `google-calendar::events::update-any` when others are on it or its guests change; for a repeating event pass the series id to change every occurrence, or an occurrence's id for that one.
- A person deletes an event: `google-calendar::events::delete`; a meeting with guests: `google-calendar::events::delete-any`, with `send_updates` `all` to email them.
- A repeating event: `google-calendar::events::create` with `recurrence` lines such as `RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10`; read a series with `google-calendar::events::list` (each series once, with its rules) and its dates with `google-calendar::events::instances`.
- A person is away or needs to focus: `google-calendar::out-of-office::create`, or `google-calendar::focus-time::create` (`google-calendar::focus-time::create-declining` to decline invitations meanwhile); where they work: `google-calendar::working-location::set`.
- A person wants an .ics file in or out: `google-calendar::events::import-ics` with the file's text, `google-calendar::calendars::export` for one.
- A function fails with `NeedsAnotherRoute`: Google's API does not offer it; tell the person what it says and the planned route rather than trying another way.
- A person shares a calendar or asks who sees it: `google-calendar::acl::list`, then `google-calendar::acl::create`, `google-calendar::acl::update` or `google-calendar::acl::delete`.
- Check what a create or answer did: `google-calendar::events::get`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- When `ticks_unknown` is true, tell the person Google did not say which calendars they ticked. The agenda may include calendars they normally hide. It reads up to 25 listed calendars across accounts using Google's tools. When `more_calendars` is true, use `google-calendar::calendars::list` and give specific `calendar_ids` to read more. Mention any `truncated`, `missed` or `missed_calendars` before treating an answer as complete.
- A null list field means unknown. Never infer a primary calendar, visibility, access rights, reminders or notification settings from it. Use `primary` to ask for events on the account's own calendar.
- On Google's tools, `google-calendar::events::list` needs `from`, `to` and `single_events: true`. It cannot filter by UID or last change, sync or include deleted events. `google-calendar::events::instances` and `google-calendar::free-busy` refuse. Do not infer free time from a partial agenda.

- `AsksFirst` means nothing was changed, because the event has guests, others would see it or lose sight of it, the calendar is somebody else's primary one, or something could be lost: call the function in `function_id`, which asks the person. `FieldNotTaken` names a field the function does not take; one that asks refuses it as `invalid_input`, naming its place. `ChangedMeanwhile` means that somebody changed the event since it was read and nothing was done: read it again. A guest's answer is no such change. Give `version` from the event you read to `google-calendar::events::update`, `google-calendar::events::delete` and `google-calendar::events::move` too. When `google-calendar::events::update-any` changes guests, `lost` names those the change took off or whose answer it reset: tell the person.
- The functions that ask fail with `NeedsPersonApproval` until the person approves exactly that call. They take what the thing is now, which the person reads: `calendar_name` from `google-calendar::calendars::list`, and `summary_now`, `start_now`, `organizer_now` (null for the calendar's own), `repeats_now`, `guests_now` (attendees whose `self` is false) and `version` from `google-calendar::events::get`. A local time needs its `time_zone` there. To delete or give away a calendar whose name others in the account's list have, hidden ones too, give `called_so_now`, how many do. `google-calendar::events::delete-any` takes `status_now`, null but for out of office and working location; `google-calendar::events::move-any` `has_label_now`; `google-calendar::events::duplicate-any` `public_details`; inviting guests, changing what guests may do, and copying an event that has guests `guests_can_invite_others_now` and `guests_can_modify_now`; `google-calendar::calendars::update-any` keeps a label by its `id` alone. `NotWhatWasApproved` says which did not hold: read again. To invite guests to an event, or to copy one that has some, also give `links_now`: its `links` from `google-calendar::events::get`, as it is.
- `public_calendar` and `public_destination` are true when `google-calendar::acl::list` has a `default` rule, or the account may not read it.
- `google-calendar::events::create-any` and `google-calendar::events::update-any` take many guests, but run only when the person allowed the call where it is shown whole; `not_shown_in_full` means they did not. They name each address once. Many other things at once may leave no room in the line the person reads, and the call is refused: change the rest with another call, once the first is done, with the `version` the first one answered.
- An update hands back what it replaced as `before`; give it back to undo it.
- `google-calendar::calendar-list::remove` may lose a calendar until its owner shares it again, asks the person and takes `name_now`, the list's `summary` of it: hide it with `google-calendar::calendar-list::update` instead, which is the only way for the account's own (`OnOwnersList`).
- Changes of events are followed, by asking Google every minute or so: `google-calendar::event::watch` for one event, `google-calendar::on-event-changed` for whole calendars of one account (the default one, unless `watchAccount` names another; a change in any other connected account raises nothing). `google-calendar::events::watch` and the watch functions for sharing, the calendar list and settings refuse until a public address takes Google's notices: list those whole and compare. It reads settings but cannot change them.
- `google-calendar::calendars::delete` and `google-calendar::calendars::clear` delete events for good; `google-calendar::acl::create` with `scope_type` `default` makes a calendar public.
- An all-day event's end is the day after its last day, in what it answers and what it takes.
- `google-calendar::free-busy` answers busy intervals, not free slots, and never event titles.
- A create or answer that fails with `UnexpectedAnswer`, `ServiceUnavailable`, or a `ServiceRefused` whose reason says so (a server error), may have happened: look before sending it again. A create given its own `id` cannot be made twice.
- Guests who use Google Calendar see every change there. `send_updates` only decides whom Google emails: guests not on Google Calendar unless given, `all`, or `none`.
- A new event's Meet link may not be there yet: read the event again with `google-calendar::events::get`. The link makes another `version` once it is there, so read again before you invite guests or change the event; a guest's answer, how many they bring along, the event's page address and how far Google is with the link make none.

## Functions

- `google-calendar::agenda` — events sorted by start from shown calendars or listed calendars when ticks are unknown.
- `google-calendar::free-busy` — busy intervals merged across accounts, and each account's own.
- `google-calendar::calendars::list` — each account's calendars with ids, titles, zones and any known settings.
- `google-calendar::events::get`, `google-calendar::events::list`, `google-calendar::events::instances` — one event; a calendar's events with their recurrence; a series' occurrences.
- `google-calendar::events::create`, `google-calendar::events::update`, `google-calendar::events::delete`, `google-calendar::events::move`, `google-calendar::events::duplicate` — make, change, delete, move and copy events without guests, not in somebody else's primary calendar.
- `google-calendar::events::create-any`, `google-calendar::events::update-any`, `google-calendar::events::delete-any`, `google-calendar::events::move-any`, `google-calendar::events::duplicate-any` — the same with guests, for invitations, in somebody else's primary calendar and where others would see it or lose sight of it; asks the person.
- `google-calendar::events::respond` — accept, decline or tentatively accept an invitation; asks the person.
- `google-calendar::events::quick-add` — make an event from a sentence, inviting whom Google reads in it; asks the person.
- `google-calendar::events::import`, `google-calendar::events::import-ics`, `google-calendar::calendars::export` — copy an event in by its UID; .ics files in and out. An event that is there already stays as it is. Never into somebody else's primary calendar.
- `google-calendar::focus-time::create`, `google-calendar::birthdays::create` — block focus time; a yearly birthday.
- `google-calendar::focus-time::create-declining`, `google-calendar::out-of-office::create`, `google-calendar::working-location::set` — decline invitations, or tell others where the person is; asks the person.
- `google-calendar::calendars::get`, `google-calendar::calendars::create`, `google-calendar::calendars::update` — a calendar itself: read, make, rename.
- `google-calendar::calendars::update-any`, `google-calendar::calendars::delete`, `google-calendar::calendars::clear`, `google-calendar::calendars::transfer` — take labels off or set working hours, delete one, empty the primary one, give one away; asks the person.
- `google-calendar::calendar-list::get`, `google-calendar::calendar-list::add`, `google-calendar::calendar-list::update`, `google-calendar::calendar-list::remove` — which calendars the account has, shows and in what colour.
- `google-calendar::acl::list`, `google-calendar::acl::get` — who a calendar is shared with.
- `google-calendar::acl::create`, `google-calendar::acl::update`, `google-calendar::acl::delete` — share it, change a role, stop; asks the person.
- `google-calendar::colors::get`, `google-calendar::settings::list`, `google-calendar::settings::get` — the palette and the account's settings.
- `google-calendar::events::restore`, `google-calendar::events::propose-time`, `google-calendar::events::change-owner`, `google-calendar::events::email-guests`, `google-calendar::calendars::print`, `google-calendar::appointment-schedules::create`, `google-calendar::settings::update`, `google-calendar::calendar-list::subscribe-url`, `google-calendar::calendars::secret-address`, `google-calendar::rooms::list`, `google-calendar::tasks::list`, `google-calendar::tasks::create` — not offered by Google's API: each refuses with `NeedsAnotherRoute`, naming the planned route.
- `google-calendar::events::watch`, `google-calendar::acl::watch`, `google-calendar::calendar-list::watch`, `google-calendar::settings::watch`, `google-calendar::channels::stop` — being told of changes as they happen; each refuses with `NeedsAnotherRoute` until a public address takes Google's notices.
- `google-calendar::on-event-changed` — the calendar event: observe it, never call it (only google-calendar does).
- `google-calendar::event::watch` — follow one event for this chat until it is over or cancelled; `google-calendar::event::unwatch` stops, `google-calendar::event::watch-status` says how it stands. Observe `google-calendar::event::on-event` first.

## Observing events

To follow one event ("tell me when they answer the invitation"), use its watch. What the calls take and say is in their live descriptions; the order matters:

1. Observe `google-calendar::event::on-event` first, with the filter `input.watch_id` on an id you make up, or a change right after the start is lost.
2. Call `google-calendar::event::watch` with the same `watch_id`. Even on accounts using Google's tools, the watch checks the Calendar API for times, status, last update, recurrence and replies without asking for the title or guest addresses. If it fails, nothing was started: remove the observer.
3. When you are notified, act on each of `items` you have not seen. An event never says who answered: read it with `google-calendar::events::get`. Unless `final_event` is true, observe again the same way before your turn ends, then call `google-calendar::event::watch-status`.
4. If the watch has ended meanwhile, act on what is in `untold`. After `no_observer` you were away too long: call `watch` again with the same `watch_id`, and skip what it names once more.
5. After changing the event yourself, call `watch` again with the same `watch_id`, so your own change does not come back as an event.

`google-calendar::on-event-changed` is called once per event created, changed or cancelled in each calendar the worker's `watchCalendars` setting names (`primary` unless set), of one account: the default one, unless `watchAccount` names another. A change in any other connected account raises nothing. It carries `kind`, `calendar` (the person's label for the calendar, from that setting), `calendar_event_id`, `recurring_event_id` (an occurrence's series), `account`, `at` and `event_id`, never the event's title, place or guests: read it with `google-calendar::events::get`. Filter on `input.kind` (`created`, `changed`, `cancelled`). It arrives up to `pollSeconds` (60) after the change, can come twice (act once per `event_id`), and a subscriber that was away while others observed misses what they got: read the agenda after a long absence. Observe it rather than polling `google-calendar::events::list`; the `::watch` functions still refuse.

```ts
worker.registerFunction("planner::on-meeting-added", async ({ input }) => {
  await plan(input.calendar, input.calendar_event_id);
  return null;
});
worker.observe(
  {
    function_id: "google-calendar::on-event-changed",
    filters: { "input.kind": { $eq: "created" } },
    capture: ["input"],
  },
  "planner::on-meeting-added"
);
```
