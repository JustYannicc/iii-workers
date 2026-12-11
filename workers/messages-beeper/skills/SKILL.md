---
name: messages-beeper
description: >-
  The Beeper backend of messages, reaching every network a person connected in Beeper Desktop, plus Beeper's own chat reminders. Use messages::* for chats and messages; reach for this worker only to set or clear a Beeper reminder on a chat.
---

# messages-beeper

This worker sits behind `messages`: it answers `messages::*` calls for every network the person has connected in Beeper Desktop, through Beeper Desktop's API, reached through connect as the connected Beeper account. Its own `messages-beeper::…` backend functions are internal and only the hub calls them.

What only Beeper does is here too: a reminder on a chat brings it back to the top of the person's inbox at a set time.

## When to Use

- A person asks to be reminded about a chat later, or to drop such a reminder.
- For reading, searching and sending messages, use `messages::*`, never this worker's internal functions.

## Boundaries

- Beeper Desktop must be running, and a Beeper account connected in connect. A `BackendUnavailable` failure says what is wrong and where to fix it; tell the person.
- Reminders change the person's inbox and need approval.

## Functions

- `messages-beeper::reminders::set` — a reminder on `chat` (an id from `messages::chats::list`) `at` a time, `dismiss_on_reply` to drop it if someone writes first
- `messages-beeper::reminders::clear` — remove the reminder on `chat`
