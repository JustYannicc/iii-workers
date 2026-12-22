# google-calendar

A person's Google Calendar as functions on the engine, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): the agenda and when they are busy across every connected account at once; events read, listed with their recurrence and occurrences, and, with approval, created (repeating, with a Meet link, a colour, attachments), changed, moved, copied, imported from and exported to .ics, answered and deleted; out of office, focus time and working location; calendars with their working hours and labels, the calendar list, sharing, colours and settings. What Google's API does not offer has a function too, which refuses and names the route planned for it.

iii ships no calendar worker yet, so there is no layer for Google Calendar to plug into: this worker is Google Calendar's own, under `google-calendar::`, so it never takes the name of a stock `calendar` worker iii may ship. Its contracts are written the way such a layer would offer them (an agenda, the calendars, busy times, an event read, created and answered), so it can become that layer's Google backend; the proposal is in [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#layers-a-service-plugs-into).

Calendar is a service of the Google suite. One Google sign-in serves Calendar, [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

## Install

```sh
iii call compose::add worker=google-calendar worker=connect
```

## Quickstart

With a Google account connected (see Configuration):

```sh
iii call google-calendar::agenda days=2
# { "events": [ { "account": "work", "calendar_id": "ada@example.com", "id": "…", "summary": "Plants", "status": "confirmed",
#   "when": { "all_day": false, "start": "2026-12-09T10:00:00+01:00", "end": "2026-12-09T10:30:00+01:00", … },
#   "my_response": "accepted", "meet_link": "…", … } ], "missed": [], "missed_calendars": [], "truncated": false }

iii call google-calendar::events::update id=e1 start=2026-12-10T10:00 end=2026-12-10T10:30 send_updates=all
# { "id": "e1", "summary": "Plants", "when": { "all_day": false, "start": "2026-12-10T10:00:00+01:00", … }, … }

iii call google-calendar::events::delete id=e1 send_updates=all
# { "deleted": "e1" }
```

## Configuration

Changed in iii while the worker runs (`pnpm call configuration::set '{"id":"default-google-calendar","value":{…}}'`).

| Setting | Default | For |
| --- | --- | --- |
| `agendaDays` | 7 | How many days `google-calendar::agenda` and `google-calendar::free-busy` look ahead without `to` |
| `mostEvents` | 250 | The most events the agenda reads from one calendar; more and it says `truncated` |
| `concurrency` | 4 | How many accounts are asked at once, and how many calendars of one account |
| `pollSeconds` | 60 | Seconds between two questions to Calendar while something observes `google-calendar::on-event-changed` (10 to 3600) |
| `eventAttempts` | 5 | Looks a calendar change may stay due (its call timed out, or it was sent and its record not saved) before it is passed over with `gave_up` on the poll's wide event (1 to 100) |
| `dueLimit` | 1000 | How many calendar changes may wait to be sent before a look is held: the token stays and the poll's wide event says `due_full` until they go out (1 to 100000) |
| `watchAccount` | `""` | The account whose calendar the event watches; empty for the default account |
| `watchCalendars` | `[{ "calendar": "primary", "label": "primary" }]` | The calendars the event watches, each a `calendar` (its id, from `google-calendar::calendars::list`) and a `label` (the person's own name for it, which the event carries instead of the id); each has its own record and lock, and a change takes effect at the next look |

### Connect an account

Whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)), with the **Google Calendar API** enabled in its Google Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Calendar is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-calendar","account":"work"}'   # the link to open
```

Calendar asks Google for six scopes, the narrowest that cover the functions, each checked on its method's reference page:

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/calendar.events` | Events on every calendar: read, list, create, change, move, import, answer, delete |
| `https://www.googleapis.com/auth/calendar.events.freebusy` | Busy times on calendars the account can see |
| `https://www.googleapis.com/auth/calendar.calendarlist` | The account's list of calendars: read, add, change how one shows, remove |
| `https://www.googleapis.com/auth/calendar.calendars` | Calendars themselves: read, create, rename, delete, clear, transfer |
| `https://www.googleapis.com/auth/calendar.acls` | Who a calendar is shared with: read, share, change, stop sharing |
| `https://www.googleapis.com/auth/calendar.settings.readonly` | The account's Calendar settings, read only |

Google's single `calendar` scope covers all six; asking for them one by one says what each part may do, and leaves out writing the account's settings. Colours are readable with any of them. Adding a scope later makes every connected account sign in again.

## Functions

Every function takes `account`, the name of a connected Google account. `google-calendar::agenda`, `google-calendar::calendars::list` and `google-calendar::free-busy` ask every account with Calendar on when it is left out, and list the ones they could not ask in `missed`, with a sign-in link where a person has to act; the others use the default account.

| Function | Does |
| --- | --- |
| `google-calendar::agenda` | Events between two times from every calendar shown in Google Calendar, of every account, sorted by start; each carries its account and calendar, whether it is all-day, and the account's own answer |
| `google-calendar::free-busy` | Busy intervals between two times, merged across accounts, and each account's and calendar's own; no event titles |
| `google-calendar::calendars::list` | Each account's calendars: id, name, primary, time zone, access role, shown or hidden, colour |
| `google-calendar::events::get` | One event: when, title, place, description, guests and their answers, video link, recurrence |
| `google-calendar::events::list` | One calendar's events, a page at a time: repeating events once with their recurrence rules, or each occurrence on its own; by time, words, kind, UID or last change; deleted ones too |
| `google-calendar::events::instances` | The occurrences of one repeating event |
| `google-calendar::events::create` | Creates an event: all-day, at a local time in the calendar's time zone, or at a moment with its offset; recurrence rules (RRULE, EXDATE…), guests and optional guests, what guests may do, a Google Meet link, reminders, colour or label, privacy, Drive attachments, whom Google emails, its own id for a safe retry |
| `google-calendar::events::update` | Changes the fields given: reschedule (all-day and timed either way), rename, guests (answers kept), recurrence, reminders, free or busy, colour, privacy, attachments, a Meet link where it has none |
| `google-calendar::events::respond` | Accepts, declines or tentatively accepts an invitation as the account, with an optional note; the other guests stay as they are |
| `google-calendar::events::move` | Moves an event to another of the account's calendars |
| `google-calendar::events::delete` | Cancels and deletes an event, or one occurrence |
| `google-calendar::events::import` | Puts a copy of an event from elsewhere into a calendar by its iCalendar UID, inviting nobody |
| `google-calendar::events::quick-add` | Creates an event from a sentence, as Google's quick add reads it |
| `google-calendar::events::duplicate` | Copies an event, as Google Calendar's Duplicate does, at its times or new ones, in its calendar or another |
| `google-calendar::events::import-ics` | Imports the events of an .ics file, each by its UID; Windows time zone names read as IANA ones; a changed occurrence (RECURRENCE-ID) or an unknown zone is named in `unreadable`, never guessed |
| `google-calendar::calendars::export` | A calendar as an .ics file: each series at its wall clock (TZID), deleted occurrences as EXDATE, changed ones with RECURRENCE-ID |
| `google-calendar::out-of-office::create` | Out of office between two times, declining invitations if asked (Workspace) |
| `google-calendar::focus-time::create` | Focus time, declining invitations and muting Chat if asked (Workspace) |
| `google-calendar::working-location::set` | Where the account works: home, an office, elsewhere |
| `google-calendar::birthdays::create` | A birthday: a private, yearly whole day |
| `google-calendar::calendars::get` | A calendar itself: name, description, place, time zone, owner, working hours, event labels, public iCal and embed addresses |
| `google-calendar::calendars::create` | Makes a secondary calendar |
| `google-calendar::calendars::update` | Renames a calendar or changes its description, place, time zone, event labels or working hours |
| `google-calendar::calendars::delete` | Deletes a secondary calendar and its events |
| `google-calendar::calendars::clear` | Deletes every event of the primary calendar |
| `google-calendar::calendars::transfer` | Gives a secondary calendar to another person of the same Workspace organization (administrators only) |
| `google-calendar::calendar-list::get` | One calendar as the account's list has it |
| `google-calendar::calendar-list::add` | Adds a calendar the account may see to its list |
| `google-calendar::calendar-list::update` | Shows, hides, recolours or renames a calendar for the account; its default reminders and what Google emails about it |
| `google-calendar::calendar-list::remove` | Takes a calendar off the account's list; the calendar stays |
| `google-calendar::acl::list` | Who a calendar is shared with, and how |
| `google-calendar::acl::get` | One sharing rule |
| `google-calendar::acl::create` | Shares a calendar with a person, a group, a domain or everyone |
| `google-calendar::acl::update` | Changes a sharing rule's role |
| `google-calendar::acl::delete` | Stops sharing with whom a rule names |
| `google-calendar::colors::get` | The colours Google Calendar offers, by id |
| `google-calendar::settings::list` | The account's Calendar settings |
| `google-calendar::settings::get` | One setting by id |

### Not reachable yet: functions that refuse and name their route

Each of these is something a person does in Google Calendar that Google's API does not offer, or (the watches) that needs a public address this worker does not have yet. Its function exists already, with the input and output it will keep, so a caller's code does not change the day its route is built; today it fails with `NeedsAnotherRoute`, saying what is missing and the route planned for it, and sends nothing.

| Function | What a person does | Planned route |
| --- | --- | --- |
| `google-calendar::events::restore` | Restore a deleted event from the bin | A patch to status `confirmed` once proven on a real account; else browser: Settings, Bin |
| `google-calendar::events::propose-time` | Propose a new time to the organizer | Browser: the event's Propose a new time |
| `google-calendar::events::change-owner` | Give an event to another person to own | Browser: the event's Change owner |
| `google-calendar::events::email-guests` | Email an event's guests | A `gmail::send` still to be added to the `gmail` worker (scope `gmail.send`), or iii's `email::send` from an email-worker account for the same address, to the addresses `google-calendar::events::get` answers |
| `google-calendar::calendars::print` | Print calendars as a PDF | Browser: Print, saved with `browser::pdf`; the events themselves come from `google-calendar::agenda` |
| `google-calendar::appointment-schedules::create` | Make a booking page | Browser: Create, Appointment schedule |
| `google-calendar::settings::update` | Change a Calendar setting | Browser: Settings |
| `google-calendar::calendar-list::subscribe-url` | Subscribe to a calendar by its iCal address | Browser: Other calendars, From URL |
| `google-calendar::calendars::secret-address` | Read a calendar's secret iCal address | Browser: the calendar's Integrate calendar |
| `google-calendar::rooms::list` | Find a meeting room | `google-admin` with the Admin SDK's rooms, for administrators; browser for others |
| `google-calendar::tasks::list`, `google-calendar::tasks::create` | See and add tasks | A `google-tasks` worker on the Google Tasks API |
| `google-calendar::events::watch`, `google-calendar::acl::watch`, `google-calendar::calendar-list::watch`, `google-calendar::settings::watch` | Be told of changes as they happen | A public HTTPS address for Google's notices: a route of iii's `http` worker (`http::on-request` with `public_webhook`, its `webhook_listener` turned on) published by iii's `tunnel` worker (`tunnel::acquire`), checking each notice's token and raising it as a google-calendar event, and watching every channel again when the tunnel's address changes; or the same through connect. Until then, observe `google-calendar::on-event-changed` (Events above) for one calendar's events, or look again: events with `google-calendar::events::list` and `updated_since`; sharing, the calendar list and settings by listing them whole |
| `google-calendar::channels::stop` | Stop being told | `channels.stop`, once the watch functions are built |

A browser route drives Google Calendar's own page through iii's `browser` worker, in a browser profile where the account is signed in to Google. Signing in there is a person's step, once per account; nothing in this worker signs in.

```sh
pnpm --filter connect dev
pnpm --filter google-calendar dev
pnpm call google-calendar::agenda '{"days":2}'
pnpm call google-calendar::free-busy '{"from":"2026-12-09T08:00:00+01:00","to":"2026-12-09T18:00:00+01:00"}'
pnpm call google-calendar::events::create '{"summary":"Plants","start":"2026-12-09T10:00","end":"2026-12-09T10:30","meet":true}'
```

The agenda expands repeating events into their single occurrences and sorts them by the moment they start, whatever their calendars' time zones; an all-day event starts at midnight in its calendar's zone. An all-day event's `end_date` is the day after its last day, as Google counts it; a timed event's `start` and `end` carry their offset. An event its organizer deleted has `when: null` and status `cancelled`.

A Meet link is made by Google in the background: a new event may come back with `meet_link: null`, and `google-calendar::events::get` shows it once it is there.

## Events

| Event | Reports |
| --- | --- |
| `google-calendar::on-event-changed` | An event created, changed or cancelled in a calendar `watchCalendars` names: `kind`, `calendar` (its label there, never the calendar's id, which for a shared calendar is often an email address), `calendar_event_id`, `recurring_event_id` (for an occurrence of a repeating event), `account`, `at` and `event_id`. Never its title, place, guests or description: read it with `google-calendar::events::get`. |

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

Google pushes changes only to a public HTTPS address (the watches below), and an engine kept off the internet has none, so the worker follows Calendar's [sync token](https://developers.google.com/workspace/calendar/api/guides/sync) instead: every `pollSeconds`, one page per tick, only while something observes the event. `google-calendar::on-event-changed::poll` is that tick; call it to look now. Its wide event names the event ids and kinds it found. A refusal (429, 5xx) doubles the wait, up to 30 minutes.

What a subscriber may rely on:

- **At least once.** The token in `state` (`changes` / `google-calendar::on-event-changed`) moves only after every change of a page was sent: act once per `event_id`. It is the account, the calendar's label, the event and Google's `updated` time (`…/cancelled/<time>` for a cancellation, so an event cancelled, restored and cancelled again is sent twice; `…/cancelled` alone when Google reports it with only the id), so it is the same in every copy of the worker and whichever token the change came after. An event Google answers without `updated` is not sent; the poll's wide event names it under `unreadable`.
- **Oldest first** by Google's `updated` within one page; a cancellation without a time comes first. Several changes to one event between two polls arrive as one.
- **While nothing observes, nothing is lost** while Google keeps the token; the first subscriber back gets what changed meanwhile. While others observe, one that is away misses what they got.
- **The first poll reads every event of the calendar** (2500 a page, a page a second) only to get a token, and reports none. So does a poll after `watchAccount` names another account (`account_changed` on the poll's wide event) or a label of `watchCalendars` another calendar (`settings_changed`), and one after Google dropped the token (410, `token_dropped`): what changed in between is not reported.
- **Bounded.** A change whose call the engine refused stays due until it goes out. One whose call timed out, or that was sent and whose record could not be saved, is sent again on at most `eventAttempts` looks, then passed over with `gave_up` on the poll's wide event. While `dueLimit` or more changes wait, the look is held: the token stays, the poll says `due_full`, and they go out from there once the engine takes them.
- `kind` is `created` when Google created the event after the newest change of the previous poll, `cancelled` when it was deleted or cancelled, and otherwise `changed`. A repeating event's changed occurrence comes as its own `calendar_event_id`, with `recurring_event_id` naming the series.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Calendar is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept. For any write, the answer may have been lost after Google acted | Look before trying again; give a create its own `id` so a retry cannot make it twice |
| `ServiceRefused` | Google Calendar answered with an error, such as 404 for an unknown event | Read its `reason` |
| `UnexpectedAnswer` | Google Calendar answered with something this worker cannot read; a create or answer may have happened | Look with `google-calendar::events::get` or the agenda before trying again |
| `BadTimes` | The times cannot make a range or an event: an end not after the start, a day mixed with a time | Fix the times |
| `NotInvited` | `google-calendar::events::respond` on an event the account is not a guest of | Nothing to answer |
| `EventCancelled` | `google-calendar::events::respond` on an event its organizer cancelled | Nothing to answer |

A calendar of an account that fails while the account's others answer is in the agenda's `missed_calendars`, not a failure. A calendar `google-calendar::free-busy` cannot read is in its account's `calendars` with `errors`, is left out of the merged `busy`, and makes `complete` false.

## What is not here, and why

- **Several event kinds at once.** `google-calendar::events::list` filters by one kind (`event_type`); Google takes several as a repeated `eventTypes` key, which connect cannot send yet. The agenda gives every kind.
- **Free slots.** `google-calendar::free-busy` answers busy intervals; finding a free hour within working hours is the caller's.
- **Uploading an attachment.** An event takes Drive files by link (`attachments`); putting a file into Drive is the Drive worker's.
- **Changing an event only if nobody else changed it** (`If-Match` with its etag): connect sends no per-call headers yet. `google-calendar::events::respond` sends only the account's own guest entry, so another guest's answer is never overwritten.

## Permissions

`google-calendar::free-busy` and `google-calendar::colors::get` may run without approval: one shows when a person is busy, not what they do, the other only Google's palette. The functions that refuse with `NeedsAnotherRoute` do nothing, and keep the posture of what they stand for. Every other read shows event titles, guests, calendar names, who a calendar is shared with or the account's settings, so it needs approval until a rule decides what an agent may read unattended, as with Gmail. Every write acts in the person's name, may email others, and some cannot be undone (`google-calendar::calendars::delete` and `google-calendar::calendars::clear` delete events for good; `google-calendar::acl::create` with `default` makes a calendar public): they always need approval.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Calendar in the Google suite: its address and scopes |
| `src/settings.ts` | What a person can tune |
| `src/contracts.ts` | The cross-account contracts (agenda, calendars, busy times), and every other contract exported from one place |
| `src/common.ts` | The account and calendar fields, whom Google emails, the failures |
| `src/event-contracts.ts`, `src/event-action-contracts.ts` | One event: read, list, occurrences, create, change, import; answer, delete, move, quick add |
| `src/calendar-contracts.ts`, `src/access-contracts.ts` | Calendars and the calendar list; sharing, colours, settings |
| `src/shapes.ts` | What they take and answer: calendar ids, times, an event, a calendar, a rule |
| `src/google.ts`, `src/google-resources.ts` | What Google answers and how it is shaped |
| `src/agenda.ts` | The agenda, the calendars and busy times, across accounts |
| `src/events.ts`, `src/event-actions.ts`, `src/times.ts` | The event handlers, and how start and end become Google's |
| `src/calendars.ts`, `src/access.ts` | The calendar, list, sharing, colour and setting handlers |
| `src/event-update.ts`, `src/event-extras.ts` | Changing an event; what an event carries beyond its time |
| `src/special-contracts.ts`, `src/special-events.ts` | Out of office, focus time, working location |
| `src/route-contracts.ts`, `src/routes.ts` | Copying an event, .ics in and out |
| `src/ics.ts`, `src/ics-write.ts`, `src/ics-zones.ts` | Reading and writing iCalendar text; Windows zone names |
| `src/time-math.ts` | Wall clocks in a zone, ranges, busy intervals merged |
| `src/calendar-list.ts` | The calendar list handlers |
| `src/event-watch.ts` | `google-calendar::on-event-changed` and the sync poll behind it |
| `src/planned-contracts.ts`, `src/watch-contracts.ts`, `src/planned.ts` | What is not reachable yet (what Google's API lacks, and watching for changes): contracts with the input they will keep, and handlers that refuse naming their route |
| `src/calendar-shapes.ts` | A calendar's shapes: list entry, the calendar itself, sharing, colours, settings |
| `src/served.ts` | Every function the worker serves |
| `tests/` | The handlers against stand-ins for connect |
| `live/` | A fake Google Calendar for proving the worker on a local engine with `packages/google-suite/live/stand-in.ts` |
