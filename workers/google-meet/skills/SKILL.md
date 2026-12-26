---
name: google-meet
description: >-
  Reads a person's Google Meet conferences, participants, recordings, transcripts and Gemini notes, makes Meet spaces, and changes them once the person approves. Use it when a person asks what was said or decided in a meeting, who attended, where a recording is, or wants a meeting link made or its settings changed.
---

# google-meet

This worker is Google Meet on the engine. Each function acts in one Google account that a person connected by signing in through `connect`; the worker holds no token. A person can connect several Google accounts and name each, such as `personal` and `work`. Every function takes that name as `account` and uses the default account when it is left out; `google-meet::conferences::list` without it asks every account and says which it could not ask.

A conference is one time people met in a space. Its participants, recordings, transcripts and smart notes hang under it, addressed by the conference's id and their own. Google keeps a conference record for 30 days after it ends. It needs `connect` on the same engine and a Google account with Meet turned on.

## When to Use

- A person asks about a recent meeting: `google-meet::conferences::list` (filter by `start_time` or `space.meeting_code`), then its transcripts, notes or participants.
- A person asks what was said: `google-meet::transcript-entries::list` reads it entry by entry; the whole transcript as text is `google-drive::files::read` with the transcript's `document_id`.
- A person asks for Gemini's summary: `google-meet::smart-notes::list`, then `google-drive::files::read` with its `document_id`.
- A person wants a meeting link now: `google-meet::spaces::create`, optionally with settings such as `access_type`. One that records, transcribes or takes notes by itself: `google-meet::spaces::create-any`, which asks the person.
- A person wants a meeting locked down or recorded automatically: `google-meet::spaces::update` with only the settings to change; asks the person.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It does not download recordings yet: `google-meet::recordings::download` fails with `NotOffered`. A recording answers its Drive file id and a link a person can play.
- The functions that ask fail with `NeedsPersonApproval` until the person approves exactly that call. They take what the thing is now, which the person reads: `meeting_code_now` and, for settings, `config_now` with the same settings as `config` (and with `moderation` OFF or ON also `chat_restriction`, `default_join_as_viewer`, `present_restriction` and `reaction_restriction`, with ON without those it gives as null) from `google-meet::spaces::get`; `email_now` and `role_now` (null when it names no role) from `google-meet::members::list`; to end a call its `active_conference_id` as `conference_id`, and `started_now` from `google-meet::conferences::get`.
- `NotWhatWasApproved` means nothing was changed: read again and ask with what it says now; with reason `not_told` Google does not say it, and the person does it in Google Meet. `AsksFirst` names the function that asks. A field the function does not take is refused as invalid input, by its path. `RecordsByItself` means that the meeting in `space_id` was made but still records, transcribes or takes notes by itself: give nobody its link, and tell the person.
- Ending a call and managing members work only in spaces this app made; Google refuses the others with 403.
- A meeting code reads a space (`google-meet::spaces::get`); every other space function wants the space id it answers and refuses a code.
- Transcript entries are cut at the `entryTextLimit` setting and say `truncated`.
- Lists come in pages: pass `next_page_token` back as `page_token`. For `google-meet::conferences::list`, pass the `account` and `page_token` from `next_pages` together, with the same `filter`.
- It does not schedule meetings in a calendar or send invitations: `google-calendar::events::create-any` with `meet: true` invites people once the person approved it, and `google-calendar::events::create` makes a meeting without guests.
- It cannot act inside a call yet (join, leave, see who waits, admit, remove, mute, chat, start or stop recording, polls, breakout rooms, live streams). Those functions exist and fail with `NotOffered`, which names the planned route.

## Functions

- `google-meet::conferences::list` / `google-meet::conferences::get` — conferences, newest first; across every account when none is named.
- `google-meet::participants::list` / `google-meet::participants::get` — who took part, and when they first joined and last left.
- `google-meet::participant-sessions::list` / `google-meet::participant-sessions::get` — each time one participant joined and left.
- `google-meet::recordings::list` / `google-meet::recordings::get` — recordings and their MP4 file in Drive.
- `google-meet::transcripts::list` / `google-meet::transcripts::get` — transcripts and their Google Doc.
- `google-meet::transcript-entries::list` / `google-meet::transcript-entries::get` — what was said, by whom, when.
- `google-meet::smart-notes::list` / `google-meet::smart-notes::get` — Gemini's notes and their Google Doc.
- `google-meet::spaces::create` — a new space with its own meeting link, which does not record by itself.
- `google-meet::spaces::create-any` — the same, recording, transcribing or taking notes by itself; asks the person.
- `google-meet::spaces::get` — a space by id or meeting code: link, settings, the conference going on.
- `google-meet::spaces::update` — change only the settings given; asks the person.
- `google-meet::spaces::end-conference` — end the call going on, removing everyone; asks the person.
- `google-meet::members::list` / `google-meet::members::get` — members of a space and their role.
- `google-meet::members::create` — add a person by email, as co-host or plain member; asks the person.
- `google-meet::members::update` / `google-meet::members::batch-update` — change one member's role, or several at once; asks the person.
- `google-meet::members::delete` — remove a member; asks the person.
- `google-meet::conferences::join` / `google-meet::conferences::leave` / `google-meet::participants::waiting` / `google-meet::participants::admit` / `google-meet::participants::remove` / `google-meet::participants::mute` — not built yet: fail with `NotOffered`.
- `google-meet::chat::send` / `google-meet::chat::list` / `google-meet::recordings::start` / `google-meet::recordings::stop` — not built yet: fail with `NotOffered`.
- `google-meet::polls::create` / `google-meet::breakout-rooms::set` / `google-meet::live-streams::start` — not built yet: fail with `NotOffered`.
- `google-meet::recordings::download` — waits on connect carrying bytes: fails with `NotOffered`.
