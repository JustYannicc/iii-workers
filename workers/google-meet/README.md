# google-meet

A person's Google Meet as functions on the engine: past and ongoing conferences, who took part, recordings, transcripts and Gemini's notes, and meeting spaces and their members, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

Meet is a service of the Google suite. One Google sign-in serves [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive), Meet and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

**Where it sits in iii.** iii has no meetings layer, so this worker is it. What a meeting leaves behind belongs to other workers: a transcript or smart note is a Google Doc, read as text with `google-drive::files::read`; a recording is an MP4 in Drive, for [`media`](https://github.com/JustYannicc/iii-workers/tree/main/workers/media) or iii's `voice` worker to put into words once connect can carry its bytes (see [Not here](#not-here)).

## Install

```sh
iii call compose::add worker=google-meet worker=connect
```

## Quickstart

With a Google account connected and Meet turned on for it (see Configuration):

```sh
iii call google-meet::conferences::list filter='start_time>="2026-12-01T00:00:00Z"'
# { "conferences": [ { "account": "work", "id": "…", "space_id": "…", "started_at": "2026-12-02T09:00:00Z",
#   "ended_at": "2026-12-02T09:45:00Z", "expires_at": "2027-01-01T09:45:00Z" } ], "missed": [], "next_pages": [] }

iii call google-meet::transcripts::list account=work conference_id=<id from the list>
# { "transcripts": [ { "id": "…", "state": "FILE_GENERATED", "document_id": "…",
#   "doc_link": "https://docs.google.com/document/d/…", "started_at": "…", "ended_at": "…" } ], "next_page_token": null }
```

A transcript's `document_id` reads as text with `google-drive::files::read`.

## Configuration

Changed while the worker runs with `configuration::set` on the entry `default-google-meet` in the default Compose namespace (`google-meet` when started directly).

| Setting | Default | For |
| --- | --- | --- |
| `entryTextLimit` | 5000 | The most characters of one transcript entry returned; longer ones are cut and marked `truncated`. Google allows up to 10,000 words in one entry |

### Connect an account

Whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and turns on the **Google Meet REST API** in its Google Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Meet is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-meet","account":"work"}'   # the link to open
```

Meet asks for three scopes, besides Google's own for who signed in:

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/meetings.space.readonly` | Reading every conference the person can see, and their spaces and members |
| `https://www.googleapis.com/auth/meetings.space.created` | Making spaces, ending their calls and managing their members; Google allows these only on spaces this app made |
| `https://www.googleapis.com/auth/meetings.space.settings` | Changing the settings of any of the person's spaces, such as the one a calendar event made |

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it; `google-meet::conferences::list` without it asks every account with Meet on. Ids are the last part of Google's resource names (`conferenceRecords/abc` is `abc`). Every function calls Meet REST API v2; none is in a preview program.

| Function | Does |
| --- | --- |
| `google-meet::conferences::list` | Conferences, newest first, by Meet's filter; across every account when none is named, `limit` per account |
| `google-meet::conferences::get` | One conference: its space, start and end |
| `google-meet::participants::list`, `google-meet::participants::get` | Who took part, their name in the call, first join and last leave |
| `google-meet::participant-sessions::list`, `google-meet::participant-sessions::get` | Each time one participant joined and left |
| `google-meet::recordings::list`, `google-meet::recordings::get` | Recordings and their MP4 file id in Drive |
| `google-meet::transcripts::list`, `google-meet::transcripts::get` | Transcripts and their Google Doc id |
| `google-meet::transcript-entries::list`, `google-meet::transcript-entries::get` | What was said, entry by entry, each cut at `entryTextLimit` |
| `google-meet::smart-notes::list`, `google-meet::smart-notes::get` | Gemini's notes and their Google Doc id |
| `google-meet::spaces::create` | Makes a space with its own link, with the settings given |
| `google-meet::spaces::get` | A space by id or meeting code: link, dial-in numbers and PIN, settings, the conference going on |
| `google-meet::spaces::update` | Changes only the settings given, at least one |
| `google-meet::spaces::end-conference` | Ends the call going on in a space this app made |
| `google-meet::members::list`, `google-meet::members::get` | Members of a space this app made |
| `google-meet::members::create`, `google-meet::members::update`, `google-meet::members::batch-update`, `google-meet::members::delete` | Adds a member by email, changes roles (one or up to 500), removes one |

```sh
pnpm --filter connect dev
pnpm --filter google-meet dev
pnpm call google-meet::conferences::list '{"filter":"start_time>=\"2026-12-01T00:00:00Z\""}'
pnpm call google-meet::transcripts::list '{"account":"work","conference_id":"<id from the list>"}'
pnpm call google-drive::files::read '{"account":"work","id":"<document_id>"}'
```

Google deletes a conference record, and everything under it, 30 days after the conference ends; the Drive and Docs files stay.

## Not built yet

What a person does inside a call is not in the Meet REST API, and a recording's bytes do not pass through connect yet. Each such thing has its function already, with the input and output it will keep; it fails with `NotOffered`, naming what is missing and the route planned, so the gap is never silent and a caller's code does not change the day the route is built.

| Function | A person can | Route planned |
| --- | --- | --- |
| `google-meet::conferences::join` | Take part: be heard and seen, share a screen, raise a hand, react, captions | iii's browser worker in the call on meet.google.com. Google's Meet Media API, which received a call's audio and video, was a Developer Preview Google discontinued; its endpoints shut down on 15 January 2027 |
| `google-meet::conferences::leave` | Leave a call | The browser worker in the call |
| `google-meet::participants::waiting`, `google-meet::participants::admit` | See who asks to join, and let them in | The browser worker in the call |
| `google-meet::participants::remove` | Remove someone from a call | The browser worker in the call |
| `google-meet::participants::mute` | Mute someone, or everyone | The browser worker in the call |
| `google-meet::chat::send`, `google-meet::chat::list` | Write and read the call's chat | The browser worker in the call; for a Workspace meeting with continuous meeting chat, the Google Chat space linked to its calendar event, through the Chat API (not checked yet) |
| `google-meet::recordings::start`, `google-meet::recordings::stop` | Start or stop a recording, transcript or Gemini's notes during a call | The browser worker in the call; ahead of a call, `google-meet::spaces::update` turns them on for a space |
| `google-meet::polls::create` | Run a poll or Q&A | The browser worker in the call |
| `google-meet::breakout-rooms::set` | Set up breakout rooms | The browser worker in the call |
| `google-meet::live-streams::start` | Live stream a call | The browser worker in the call |
| `google-meet::recordings::download` | Download a recording | Drive's `files::download` with the recording's `drive_file_id` (`drive::files::download` on main, `google-drive::files::download` after Drive's rename), into iii's storage worker for `media`. Connect carries files now, but answers at most `most_answer_megabytes` (10 by default), and most recordings are larger |

The browser route needs iii's `browser` worker with a profile in which a person has signed in to the Google account once; Google refuses most automated sign-ins, so a person does it by hand. Nothing here signs in.

Scheduling a meeting with a Meet link is `google-calendar::events::create` with `meet: true`. Not possible for any route: choosing a camera, microphone and speakers, or a background, belongs to the person's own device.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Meet is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Meet answered with an error: 404 for an unknown id, 403 for a space this app did not make | Read its `reason` |
| `UnexpectedAnswer` | Meet answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `PageNeedsAccount` | `google-meet::conferences::list` got a `page_token` without its account | Pass the account from `next_pages` with it |

## Permissions

Reading conferences, recordings, participant sessions and spaces changes nothing and names nobody, so agents may call those without approval. Participants and members name people; transcripts, transcript entries and smart notes are what people said (a transcript's `document_id` reads as text through `google-drive::files::read`, which is open, so the gate is here). Those need approval, as does every function that makes, changes or ends something in the person's name. `iii-permissions.yaml` lists the open ones.

## Not here

- **A recording's bytes.** A recording is an MP4 in the person's Drive, and Google serves it only with the account's token; `media::download` fetches a link without any token. Connect carries files now (`service.download`, base64 answers up to `most_answer_megabytes`, 10 by default), and Drive's `files::download` uses it, but most recordings are larger than that, and the media worker takes a file from storage, not base64. Each recording answers its `drive_file_id` and `play_link` for when it can.
- **Transcript Docs as text** are `google-drive::files::read` with the `document_id`, which needs Drive turned on for the account.
- **Events** when a conference starts or a transcript is ready come from Google Workspace Events, not this API.

## Proving it without a Google account

`live/fake.ts` is an in-memory Meet for the stand-in in [`google-suite`](https://github.com/JustYannicc/iii-workers/tree/main/packages/google-suite#proving-a-google-worker-without-a-google-account): each account has one ended conference with a participant, a recording, a transcript and a smart note, and spaces and members made through the worker are kept while it runs.

## Files

| File | For |
| --- | --- |
| `src/service.ts`, `src/settings.ts` | Meet in the Google suite: its address and scopes; the settings |
| `src/contracts.ts` | The contracts, from `src/conference-contracts.ts`, `src/artifact-contracts.ts`, `src/space-contracts.ts`, with the shapes in `src/shared.ts` |
| `src/conferences.ts`, `src/artifacts.ts`, `src/spaces.ts` | The handlers |
| `src/planned-contracts.ts`, `src/planned.ts` | What is not built yet: contracts with their final input and output, and handlers that refuse with the route |
| `src/google.ts`, `src/request.ts` | Meet's answers and how they become outputs; paths, pages and the wide event |
| `tests/` | The handlers against a stand-in for connect |
| `live/fake.ts` | Meet faked for a proof on a local engine |
