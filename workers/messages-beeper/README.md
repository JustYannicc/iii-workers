# messages-beeper

A backend of [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages) that reaches every chat network a person has connected in [Beeper](https://www.beeper.com) (WhatsApp, Signal, Telegram, Instagram, Messenger, X, LinkedIn, Discord, Slack, Google Messages for SMS and RCS, iMessage on a Mac), through the [Beeper Desktop API](https://developers.beeper.com/desktop-api), Beeper Desktop's own API. Callers use `messages::*`; this worker answers behind it. It reaches Beeper Desktop through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) as a connected Beeper account and never holds Beeper's token.

## Install

```sh
iii call compose::add worker=messages worker=messages-beeper worker=connect
```

## Quickstart

1. In Beeper Desktop, turn the API on and create a token: Settings → Integrations, **+** next to Approved connections.
2. Give Beeper Desktop an HTTPS address the engine reaches, since connect sends credentials over HTTPS only: turn on **Remote Access** (Settings → Integrations → Advanced) and put HTTPS in front of it, for example with Tailscale Serve on that machine.
3. Keep the token in iii's secret store, readable by connect, and link the account on connect's page: the service **Beeper**, the address from step 2 as its site, and where the token is kept.
4. Then:

```sh
iii call messages::accounts::list
# { "accounts": [ { "id": "beeper:whatsapp", "network": "WhatsApp", "status": "connected", … } ], "unanswered": [] }
```

## Configuration

Entry `messages-beeper` in iii's configuration worker. Change it with `configuration::set`; the next call uses the new value. Where Beeper Desktop is, and its token, belong to the connected account, not to these settings.

| Setting | Default | What it does |
| --- | --- | --- |
| `events` | `true` | Pass new messages on to `messages::on-message` |
| `pollSeconds` | `15` | How often Beeper Desktop is asked for new messages |
| `mostWaiting` | `100` | How many new messages may wait to be passed on at once; past it the rest stay in Beeper until there is room |
| `raiseAttempts` | `5` | How many looks may pass on a message without knowing it arrived before it is given up as `gave_up` |
| `mostAttachmentMegabytes` | `10` | The largest attachment handed over, at most 25; connect's own limit applies too, and the hub's `mostFileMegabytes` (storage takes at most 10 MiB through the engine) |

## Why REST, not Beeper's MCP server

Beeper Desktop has an MCP server of its own (`/v0/mcp`, Streamable HTTP, a Bearer token or OAuth). Its tools, as documented for Beeper Desktop 4.3.326: `search`, `search_chats`, `get_chat`, `search_messages`, `list_messages`, `download_attachment`, `get_accounts`, `search_contacts`, `send_message`, `upload_file`, `start_chat`, `edit_message`, `delete_message`, `react`, `archive_chat`, `set_chat_reminder`, `clear_chat_reminder`, `focus_app`, `search_docs`. A vendor's server comes in through iii's `mcp-client` where it covers what is needed ([docs/mcp-servers.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/mcp-servers.md)); this one does not:

- **Missing operations:** getting one message, marking a chat read or unread, muting, pinning, low priority, renaming, a disappearing timer, creating a group, an attachment's bytes for a caller on another machine (`download_attachment` saves the file on the Desktop machine and answers its path), and any feed of new messages.
- **Answers shaped for a model:** markdown, message text cut at 1000 characters, `send_message` answering a deeplink rather than the message's id, and no structured output.

So this worker stays on the REST API, and is looked at again when Beeper adds those tools or structured output. An agent may still use Beeper's own MCP server through `mcp-client` beside it.

## Functions

Every function `messages` calls, under `messages-beeper::`, internal: `accounts::list`, `chats::list`, `chats::get`, `chats::start`, `chats::create`, `chats::update`, `chats::mark-read`, `chats::mark-unread`, `chats::members`, `chats::admins`, `chats::leave`, `people::search`, `people::block`, `list`, `search`, `get`, `send`, `edit`, `delete`, `react`, `pin`, `forward`, `report`, `typing`, `polls::create`, `profile::update`, `calls::start`, `locations::share`, `stories::post`, `attachments::get`. Call `messages::*` instead. `messages-beeper::events::look` is its own timer's.

Those Beeper Desktop's API has no way to do answer `NotSupported`, with the route that does them for the chat's or account's network (`needs another route: the network's own app …`), or, where the network has no such thing, `not possible: …`: group members and admins, leaving a group, blocking, typing, pinning, forwarding and reporting a message, sharing a location, polls, profiles, stories and calls (Beeper does not carry calls; the network's own app makes them). The table in the `messages` README has every row.

What only Beeper does, called directly with a chat id as `messages` gave it:

| Function | For |
| --- | --- |
| `messages-beeper::reminders::set` | Bring a chat back to the top of the inbox at a time, optionally only if nobody wrote since |
| `messages-beeper::reminders::clear` | Clear that reminder |

## Events

Every `pollSeconds` the worker asks Beeper Desktop, through connect, for the messages sent since where it got to, and hands each new one to `messages::backends::deliver`, which raises `messages::on-message` with ids only. Each look is one call of `messages-beeper::events::look`, whose wide event carries counts and codes, never what a message said. Connect carries requests, not sockets, so edits and deletions are not passed on as they happen: `messages::list` shows them.

It follows the events rule of [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service). What it took, where it got to and how often it raised each event live in iii's state (scope `messages-beeper`, key `events`), so a restart neither raises again what was recorded nor loses its place. The first look is the starting point and raises nothing. A look takes what is new into the record by compare-and-set, counting one more attempt for every event waiting, then hands each over through the engine (`{ dispatch: "remote" }`), oldest first, and records by a second compare-and-set which the engine took. Each event carries an `event_id` made of its chat and message id, the same in every copy. Events are **recorded once and delivered at least once**: an observer that must act once deduplicates on `event_id`.

- An event the engine refused (the hub or `messages::on-message` not there, `FORBIDDEN`) never landed: its attempt is given back, and it is raised again at the next look, without bound.
- One that may have landed (a timeout, a lost answer, a record not written after the raise) keeps its attempt. After `raiseAttempts` it is raised no more: the look reports `gave_up` with its `event_id`, logs a warning, and keeps the id in the record's `given_up`.
- At most `mostWaiting` events wait at once (`full`): newer messages stay in Beeper, and the cursor moves only past what was taken.
- Beeper's search pages newest first, and a look reads at most 5 pages. When a stretch is longer, the look takes nothing and the next reads its older half first, so none of it is skipped; a stretch of more messages than a look reads, all sent at the same moment, is the one thing it cannot split (`cut_short`).

## Attachments

An attachment's id names the message that holds it and its place there, never Beeper's address for the file. The address is read from the message again when the file is fetched, so a caller can fetch only what Beeper put in a message. The bytes go to the hub, which puts them into iii's storage worker for its caller; a file to send arrives from the hub as bytes it read from storage, and goes up to Beeper Desktop before the message that names it.

## Networks' terms

Beeper reaches several networks through bridges those networks did not make. Instagram, Messenger, LinkedIn, X and Discord forbid automated use of personal accounts in their terms, and can checkpoint, limit or close an account they see as automated. Every write through `messages` needs approval and keeps a person's pace; writing only what the person asked for, only to people they already talk to, keeps the risk low.

## Privacy

Every answer holds other people's messages: the worker keeps them out of traces (`III_DISABLE_TRACE_PAYLOADS=1`, set by the worker itself whatever its environment says) and out of wide events, which carry counts, networks and media types only.

## Answering only the hub

Every backend function refuses a call that does not come from the `messages` hub, by the engine's name for the calling worker, so no write gets past the hub's rules; agent-guard also denies agents those functions by default. When the hub runs under another name (Compose names workers after their containers), set `MESSAGES_HUB_WORKER` in this worker's environment. The reminders, Beeper's own, are called by the person directly.

## Permissions

Every function is denied to agents except the reminders, which need approval: the backend functions are reached through `messages`, which asks the rules, and their writes still say they write, so with the guard on a direct call is decided by the rules.
