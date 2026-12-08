# google-calendar

A person's Google Calendar as functions on the engine, for any Google account connected through [`signalbox-connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): the agenda and when they are busy across every connected account at once, their calendars, one event, and, with approval, creating an event and answering an invitation.

iii ships no calendar worker yet, so there is no layer for Google Calendar to plug into: this worker is Google Calendar's own, under `google-calendar::`, so it never takes the name of a stock `calendar` worker iii may ship. Its contracts are written the way such a layer would offer them (an agenda, the calendars, busy times, an event read, created and answered), so it can become that layer's Google backend; the proposal is in [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#layers-a-service-plugs-into).

Calendar is a service of the Google suite. One Google sign-in serves Calendar, [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

## Install

```sh
iii call compose::add worker=google-calendar worker=signalbox-connect
```

## Quickstart

With a Google account connected (see Configuration):

```sh
iii call google-calendar::agenda days=2
# { "events": [ { "account": "work", "calendar_id": "ada@example.com", "id": "…", "summary": "Plants", "status": "confirmed",
#   "when": { "all_day": false, "start": "2026-12-09T10:00:00+01:00", "end": "2026-12-09T10:30:00+01:00", … },
#   "my_response": "accepted", "meet_link": "…", … } ], "missed": [], "missed_calendars": [], "truncated": false }

iii call google-calendar::free-busy from=2026-12-09T08:00:00+01:00 to=2026-12-09T18:00:00+01:00
# { "busy": [ { "start": "2026-12-09T09:00:00Z", "end": "2026-12-09T09:30:00Z" } ], "complete": true,
#   "accounts": [ { "account": "work", "calendars": [ { "calendar_id": "primary", "busy": [ … ], "errors": [] } ] } ],
#   "from": "…", "to": "…", "missed": [] }
```

## Configuration

Changed in iii while the worker runs (`pnpm call configuration::set '{"id":"google-calendar","value":{…}}'`).

| Setting | Default | For |
| --- | --- | --- |
| `agendaDays` | 7 | How many days `google-calendar::agenda` and `google-calendar::free-busy` look ahead without `to` |
| `mostEvents` | 250 | The most events the agenda reads from one calendar; more and it says `truncated` |
| `concurrency` | 4 | How many accounts are asked at once, and how many calendars of one account |

### Connect an account

Whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)), with the **Google Calendar API** enabled in its Google Cloud project. After that, a person opens `<public_url>/connect`, ticks Calendar under **Google**, presses **Connect Google** and agrees at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-calendar","account":"work"}'   # the link to open
```

Calendar asks Google for three scopes, the narrowest that cover the functions:

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/calendar.events` | Reading events on every calendar, creating them, answering invitations |
| `https://www.googleapis.com/auth/calendar.calendarlist.readonly` | The calendars in the person's list, which are shown, their time zones |
| `https://www.googleapis.com/auth/calendar.events.freebusy` | Busy times on calendars the account can see |

`calendar.events` is Google's narrowest scope that both reads every calendar's events and creates and answers them; it would also let a worker change or delete any event the account can edit, though this one only creates and answers. None of the three lets it share a calendar, delete one or change its settings. Adding a scope later makes every connected account sign in again.

## Functions

Every function takes `account`, the name of a connected Google account. `google-calendar::agenda`, `google-calendar::calendars::list` and `google-calendar::free-busy` ask every account with Calendar on when it is left out, and list the ones they could not ask in `missed`, with a sign-in link where a person has to act; the others use the default account.

| Function | Does |
| --- | --- |
| `google-calendar::agenda` | Events between two times from every calendar shown in Google Calendar, of every account, sorted by start; each carries its account and calendar, whether it is all-day, and the account's own answer |
| `google-calendar::calendars::list` | Each account's calendars: id, name, primary, time zone, access role, shown or hidden, colour |
| `google-calendar::free-busy` | Busy intervals between two times, merged across accounts, and each account's and calendar's own; no event titles |
| `google-calendar::events::get` | One event: when, title, place, description, guests and their answers, video link |
| `google-calendar::events::create` | Creates an event: all-day, at a local time in the calendar's time zone, or at a moment with its offset; guests, a Google Meet link, reminders, whom Google emails |
| `google-calendar::events::respond` | Accepts, declines or tentatively accepts an invitation as the account, with an optional note; the other guests stay as they are |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-calendar dev
pnpm call google-calendar::agenda '{"days":2}'
pnpm call google-calendar::free-busy '{"from":"2026-12-09T08:00:00+01:00","to":"2026-12-09T18:00:00+01:00"}'
pnpm call google-calendar::events::create '{"summary":"Plants","start":"2026-12-09T10:00","end":"2026-12-09T10:30","meet":true}'
```

The agenda expands repeating events into their single occurrences and sorts them by the moment they start, whatever their calendars' time zones; an all-day event starts at midnight in its calendar's zone. An all-day event's `end_date` is the day after its last day, as Google counts it; a timed event's `start` and `end` carry their offset. An event its organizer deleted has `when: null` and status `cancelled`.

A Meet link is made by Google in the background: a new event may come back with `meet_link: null`, and `google-calendar::events::get` shows it once it is there.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Calendar is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept. For a create or an answer, the answer may have been lost after Google acted | Try again later; give a create its own `id` so a retry cannot make it twice |
| `ServiceRefused` | Google Calendar answered with an error, such as 404 for an unknown event | Read its `reason` |
| `UnexpectedAnswer` | Google Calendar answered with something this worker cannot read; a create or answer may have happened | Look with `google-calendar::events::get` or the agenda before trying again |
| `BadTimes` | The times cannot make a range or an event: an end not after the start, a day mixed with a time | Fix the times |
| `NotInvited` | `google-calendar::events::respond` on an event the account is not a guest of | Nothing to answer |
| `EventCancelled` | `google-calendar::events::respond` on an event its organizer cancelled | Nothing to answer |

A calendar of an account that fails while the account's others answer is in the agenda's `missed_calendars`, not a failure. A calendar `google-calendar::free-busy` cannot read is in its account's `calendars` with `errors`, is left out of the merged `busy`, and makes `complete` false.

## What is not here, and why

- **Changing or deleting events, quick add, moving events, calendars, sharing (ACLs), settings, colours, watch channels.** Signalbox had these as generated wrappers over Google's API that nothing called. They are not carried over (no generated-tool importer is planned); add one by hand when it is wanted, with the scope it needs, knowing every account then signs in again.
- **Leaving out working-location, focus-time or birthday entries.** Google filters them with a repeated `eventTypes` query, which connect cannot send yet; they come with the rest, each with its own title.
- **Free slots.** `google-calendar::free-busy` answers busy intervals; finding a free hour within working hours is the caller's.
- **Repeating events from `google-calendar::events::create`** (recurrence rules) and **attachments**.
- **Changing an event only if nobody else changed it** (`If-Match` with its etag): connect sends no per-call headers yet. `google-calendar::events::respond` sends only the account's own guest entry, so another guest's answer is never overwritten.

## Permissions

`google-calendar::free-busy` may run without approval: it shows when a person is busy, not what they do. Every other read shows event titles, guests and calendar names, so it needs approval until a rule decides what an agent may read unattended, as with Gmail. Creating an event and answering an invitation act in the person's name and may email others: they always need approval.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Calendar in the Google suite: its address and scopes |
| `src/settings.ts` | What a person can tune |
| `src/contracts.ts` | The functions' contracts and failures |
| `src/shapes.ts` | What they take and answer: calendar ids, times, an event, a calendar |
| `src/google.ts` | What Google answers and how it is shaped |
| `src/agenda.ts` | The agenda, the calendars and busy times, across accounts |
| `src/events.ts` | One event: read, create, answer |
| `tests/` | The handlers against stand-ins for connect |
| `live/fake.ts` | A fake Google Calendar for proving the worker on a local engine with `packages/google-suite/live/stand-in.ts` |
