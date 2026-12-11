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
| `mostAttachmentMegabytes` | `10` | The largest attachment handed over, at most 25; connect's own limit applies too |

## Functions

Every function `messages` calls, under `messages-beeper::`, internal: `accounts::list`, `chats::list`, `chats::get`, `chats::start`, `chats::create`, `chats::update`, `chats::mark-read`, `chats::mark-unread`, `chats::members`, `chats::leave`, `people::search`, `people::block`, `list`, `search`, `get`, `send`, `edit`, `delete`, `react`, `pin`, `typing`, `polls::create`, `profile::update`, `calls::start`, `stories::post`, `attachments::get`. Call `messages::*` instead. `messages-beeper::events::look` is its own timer's.

Those Beeper Desktop's API has no way to do answer `NotSupported`: group members, leaving a group, blocking, typing, pinning a message, polls and profiles need another route; calls and stories are not possible through Beeper. The table in the `messages` README has every row.

What only Beeper does, called directly with a chat id as `messages` gave it:

| Function | For |
| --- | --- |
| `messages-beeper::reminders::set` | Bring a chat back to the top of the inbox at a time, optionally only if nobody wrote since |
| `messages-beeper::reminders::clear` | Clear that reminder |

## Events

Every `pollSeconds` the worker asks Beeper Desktop, through connect, for messages since its last look, and hands each new one to `messages::on-message`, once. Each look is one call of `messages-beeper::events::look`, with its own wide event saying how many were new. Connect carries requests, not sockets, so edits and deletions are not passed on as they happen: `messages::list` shows them.

## Attachments

An attachment's id names the message that holds it and its place there, never Beeper's address for the file. The address is read from the message again when the file is fetched, so a caller can fetch only what Beeper put in a message.

## Networks' terms

Beeper reaches several networks through bridges those networks did not make. Instagram, Messenger, LinkedIn, X and Discord forbid automated use of personal accounts in their terms, and can checkpoint, limit or close an account they see as automated. Every write through `messages` needs approval and keeps a person's pace; writing only what the person asked for, only to people they already talk to, keeps the risk low.

## Privacy

Every answer holds other people's messages: the worker keeps them out of traces (`III_DISABLE_TRACE_PAYLOADS=1`) and out of wide events, which carry counts, networks and media types only.

## Answering only the hub

Every backend function refuses a call that does not come from the `messages` hub, by the engine's name for the calling worker, so no write gets past the hub's rules; agent-guard also denies agents those functions by default. When the hub runs under another name (Compose names workers after their containers), set `MESSAGES_HUB_WORKER` in this worker's environment. The reminders, Beeper's own, are called by the person directly.

## Permissions

Every function is denied to agents except the reminders, which need approval: the backend functions are reached through `messages`, which asks the rules, and their writes still say they write, so with the guard on a direct call is decided by the rules.
