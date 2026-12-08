---
name: google-calendar
description: >-
  Reads a person's Google Calendar across every connected Google account (the agenda, when they are busy, their calendars, one event) and, with approval, creates events and answers invitations. Use it to brief a person on their day, find a time to meet, or put something in their calendar.
---

# google-calendar

This worker is Google Calendar. Each function acts in Google accounts a person connected by signing in through `signalbox-connect`; the worker holds no token. A person can connect several Google accounts and name each, such as `personal` and `work`. The agenda, the calendars and busy times ask every connected account at once when no `account` is named, so one call answers "what is on today" across work and personal life; the accounts that could not be asked are listed in `missed`, with a sign-in link when a person has to act.

It needs `signalbox-connect` running on the same engine and a Google account with Calendar turned on.

## When to Use

- A person asks what is on today or this week: `google-calendar::agenda` with `days`, or `from` and `to` with their offset.
- An automation briefs a person on their day: `google-calendar::agenda`; each event says its account, calendar, whether it is all-day, and how the person answered.
- Finding a time to meet: `google-calendar::free-busy` across every account, then pick a gap in `busy`. Give a colleague's address in `calendar_ids` to see theirs where the account may; when `complete` is false a calendar could not be read, and a gap is not proof of free time.
- A person asks to put something in their calendar: `google-calendar::events::create`. A local time such as `2026-12-09T10:00` is taken in the calendar's time zone; a day such as `2026-12-09` makes an all-day event; `meet` adds a Google Meet link.
- A person accepts or declines an invitation: `google-calendar::events::respond` with the event id from the agenda and its `calendar_id`. That answers one occurrence; to answer a whole repeating series, pass its `recurring_event_id` as the id.
- Check what a create or answer did: `google-calendar::events::get`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It cannot change or delete an event, move it, share a calendar or change settings. Repeating events cannot be created.
- An all-day event's end is the day after its last day, in what it answers and what it takes.
- `google-calendar::free-busy` answers busy intervals, not free slots, and never event titles.
- A create or answer that fails with `UnexpectedAnswer` or `ServiceUnavailable` may have happened: look before sending it again. A create given its own `id` cannot be made twice.
- Creating an event with `send_updates` `all` emails the guests; without it Google sends no invitations, though it may still send some notices.
- A new event's Meet link may not be there yet: read the event again with `google-calendar::events::get`.

## Functions

- `google-calendar::agenda` — events between two times from every shown calendar of every account, sorted by start.
- `google-calendar::calendars::list` — each account's calendars with ids, time zones, access and whether they are shown.
- `google-calendar::free-busy` — busy intervals merged across accounts, and each account's own.
- `google-calendar::events::get` — one event with its guests and their answers.
- `google-calendar::events::create` — a new event, with guests, a Meet link and reminders.
- `google-calendar::events::respond` — accept, decline or tentatively accept an invitation; other guests stay as they are.
