# messages

One door to a person's own chats on every network: accounts, chats, messages, people, attachments, read state, sending, reacting, editing and deleting, and every new message as an iii event. Each network sits behind it as a backend, a worker named `messages-<backend>`, the way providers sit behind iii's `llm-router` and `judge`: a caller uses `messages::*` and never learns which backend answered. It acts as the person, on their own accounts, not as a bot.

[`messages-beeper`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages-beeper) is the first backend: through Beeper Desktop it reaches every network the person has connected there (WhatsApp, Signal, Telegram, Instagram, Messenger, X, LinkedIn, Discord, Slack, Google Messages for SMS and RCS, iMessage on a Mac).

**Beside iii's own `whatsapp`, `slack` and `telegram-bot`.** iii's `whatsapp` worker, in its linked-phone mode, is the person's own WhatsApp account, paired as a linked device; its Cloud API mode is a business number, not the person. `slack` acts as a bot, or as a person with a user token. `telegram-bot` is a bot that talks to an agent, never the person's own Telegram. Each has functions of its own and none answers for every network, so `messages` is the layer, and these sit beside it. iii's `whatsapp` becomes a backend once a `messages-whatsapp` worker serves this layer's backend contract by calling it, which needs it to hand over what a received photo needs to be downloaded and which message a reaction is on; WhatsApp then works with or without Beeper, behind the same functions.

## Install

```sh
iii call compose::add worker=messages worker=messages-beeper worker=connect
```

## Quickstart

With a backend running and its account connected (see its README):

```sh
iii call messages::accounts::list
# { "accounts": [ { "id": "beeper:whatsapp", "network": "WhatsApp", "status": "connected", … } ], "unanswered": [] }

iii call messages::chats::list unread_only=true limit=5
# { "chats": [ { "id": "beeper:!abc:beeper.com", "title": "Ada", "network": "WhatsApp", "unread_count": 2, … } ], "has_more": true, "older": "eyJiZWVwZXIiOi…", "unanswered": [] }

iii call messages::send chat='beeper:!abc:beeper.com' to=Ada network=WhatsApp text='On my way'
# { "chat": "beeper:!abc:beeper.com", "message": "pending-1" }
```

## Configuration

The hub's environment, set by whoever runs the engine: `MESSAGES_OWN_CHATS`, the chats named as the person's own (below). Entry `messages` in iii's configuration worker for the rest. Change it with `configuration::set`; the next call uses the new value.

| Setting | Default | What it does |
| --- | --- | --- |
| `backendSeconds` | `30` | How long the hub waits for a backend before saying it is unavailable. A send that times out may still have gone out: check with `messages::get` before sending again |
| `sendsPerMinute` | `6` | The most writes to people per network in a minute, whoever calls |
| `sendsPerHour` | `60` | The same, per hour |

## What a person can do, and how

Every row is something a person does in a network's own app, with the function for it, for each network reached through `messages-beeper`. **API**: through Beeper's API. **route**: Beeper's API cannot, another route can (Beeper's app, the network's own pages through web-sessions, the network's own API); the function exists and refuses with `NotSupported` and `route: another_route` until that route is built. **—**: not possible for that network; the function refuses with `route: not_possible`. A network's limits are read from the chat itself, so an edit Reddit or SMS cannot make is refused before anything is sent.

| What a person does | Function | WhatsApp | Signal | Telegram | Instagram | X | LinkedIn | Discord | Reddit | SMS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| See their accounts and whether each works | `messages::accounts::list` | API | API | API | API | API | API | API | API | API |
| See, filter and find their chats | `messages::chats::list` | API | API | API | API | API | API | API | API | API |
| Open a chat | `messages::chats::get` | API | API | API | API | API | API | API | API | API |
| Read the history | `messages::list` | API | API | API | API | API | API | API | API | API |
| Search messages | `messages::search` | API | API | API | API | API | API | API | API | API |
| See one message, or whether a send went out | `messages::get` | API | API | API | API | API | API | API | API | API |
| Send text, a file or a voice note, or reply | `messages::send` | API | API | API | API | API | API | API | API | API |
| Edit what they sent | `messages::edit` | API | API | API | API ¹ | API ² | API ³ | API | — | — |
| Unsend | `messages::delete` | API | API | API | API | API ² | API ³ | API | API ³ | API |
| React | `messages::react` | API | API | API | API | API | API | API | API | API |
| Mark read or unread | `messages::chats::mark-read`, `::mark-unread` | API | API | API | API | API | API | API | API | API |
| Mark read without telling the others | none: `messages::list` reads without marking anything | — | — | — | — | — | — | — | — | — |
| Archive, mute, pin a chat, rename a group, make messages disappear | `messages::chats::update` | API | API | API | API | API | API | API | API | API |
| Start a chat with someone | `messages::chats::start` | API | API | API | API | API | API | API | API | API |
| Make a group | `messages::chats::create` | API | API | API | API | API | API | API | API | API |
| Find someone to write to | `messages::people::search` | API | API | API | API | API | API | API | API | API |
| Open a photo, voice note or file | `messages::attachments::get` | API | API | API | API | API | API | API | API | API |
| Be told of a new message | `messages::on-message` (`new`) | API | API | API | API | API | API | API | API | API |
| Be reminded of a chat later | `messages-beeper::reminders::set` | API | API | API | API | API | API | API | API | API |
| Be told a message was edited or deleted | `messages::on-message` (`edited`, `deleted`) | route | route | route | route | route | route | route | route | route |
| Add or remove people in a group | `messages::chats::members` | route | route | route | route | route | route | route | route | route |
| Leave a group | `messages::chats::leave` | route | route | route | route | route | route | route | route | route |
| Block someone | `messages::people::block` | route | route | route | route | route | route | route | route | route |
| Show that they are typing | `messages::typing` | route | route | route | route | route | route | route | route | route |
| Pin a message | `messages::pin` | route | route | route | — | — | — | route | — | — |
| Start a poll | `messages::polls::create` | route | route | route | route | — | — | route | — | — |
| Change their own name, about line or photo; LinkedIn's headline, about, experience, education, skills, featured and open to work | `messages::profile::update` | route | route | route | route | route | route ⁴ | route | route | — |
| Post a story or status | `messages::stories::post` | — | — | route | route | — | — | — | — | — |
| Call | `messages::calls::start` | — | — | — | — | — | — | — | — | — |
| **Through the API / needs another route / not possible** |  | **18 / 8 / 3** | **18 / 8 / 3** | **18 / 9 / 2** | **18 / 8 / 3** | **18 / 6 / 5** | **18 / 6 / 5** | **18 / 8 / 3** | **17 / 6 / 6** | **17 / 5 / 7** |

¹ within 15 minutes. ² in encrypted chats only. ³ within 60 minutes. ⁴ through a `linkedin` worker on the person's signed-in web session.

Writes another person sees are in the table as what the route can do; each runs only on the person's approval of exactly that call (only a plain text to the person's own chat needs none), as [Writes show what they do](#writes-show-what-they-do) says.

## Functions

| Function | For |
| --- | --- |
| `messages::backends::list` | The backends running, with the networks each reaches |
| `messages::accounts::list` | Every account on every network, with whether it works |
| `messages::chats::list`, `messages::chats::get` | Chats, newest activity first, and one chat |
| `messages::list`, `messages::search`, `messages::get` | History, search, one message |
| `messages::send`, `messages::edit`, `messages::delete`, `messages::react` | Write in a chat |
| `messages::chats::start`, `messages::chats::create` | A new direct chat or group |
| `messages::chats::update`, `messages::chats::mark-read`, `messages::chats::mark-unread` | A chat's settings and read state |
| `messages::chats::members`, `messages::chats::leave`, `messages::people::block`, `messages::typing`, `messages::pin`, `messages::polls::create`, `messages::profile::update`, `messages::calls::start`, `messages::stories::post` | The rows above |
| `messages::attachments::get`, `messages::people::search` | A file's bytes; people to write to |
| `messages::chats::own`, `messages::chats::own-candidates` | The chats the person named as their own; chats that look like theirs, to name |
| `messages::on-message` | Event: a message arrived, was edited or deleted, ids only, delivered at least once (deduplicate on `event_id`). Private: only messages calls it, others observe it |
| `messages::backends::deliver` | How a backend hands over one event; the hub raises it through the engine. Internal |

**Ids.** Accounts, chats and attachments carry their backend: `beeper:whatsapp`, `beeper:!abc:beeper.com`. Messages are named with their chat and people with their account, so theirs are the network's own. A call that names no account asks every backend at once; one that cannot answer is listed under `unanswered` with why, and with the cursor that asks it again where it was. `has_more` speaks only for those that answered.

**Paging.** `older` pages back until no backend that answered has anything more; a chat's history also gives `newer`, and its `has_more` is about the direction paged. A cursor holds each asked backend's own cursor; one that holds no page of the backend a call names is refused with `BadId`. `limit` counts per backend asked, and order by time holds within a page.

## Writes show what they do

Every write names, besides the chat's or account's id, who it is about and the `network`, in words: `to` (the chat's title) for a write in a chat, and a `name` beside every person's id. That is what the person approving it reads, with the text, and the hub checks each against the chat, the account and the network's own directory before anything happens: a mismatch, or an id that no longer resolves to the name shown, is refused with `NotWhatWasShown`. Each write tells the rules guard it writes.

**Everything others see runs on the person's approval of exactly that call.** Sending someone something is treated like spending, through [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval): the write acts only on a receipt approval-gate keeps when the person allows exactly that call, with exactly those arguments, and spends it once. Stock approval-gate keeps no receipts yet (person-approval's README says what it needs), so on it every such write is refused (`gate_without_receipts`). That is a message, an edit, an unsend, a reaction, a read receipt (marking read), typing, a pinned message, leaving a group, a group's name, description or disappearing timer, a new chat or group, people added, a poll, a call, a block, a profile and a story. The checks above run first, so a call that shows the wrong chat spends no approval; the approval runs before the pace, so a call nobody approved spends no slot. Archiving, muting, pinning a chat, low priority and marking unread change only what the owner sees: no approval.

Otherwise the write fails with `NeedsPersonApproval` and nothing is sent. Its `reason` says why, for the person and the operator: nobody allowed it (it was let through by an allow rule, an "always allow" grant or mode `full`, none of which leaves a receipt), the allow was used, the arguments changed, it did not come through the agent harness, no gate with receipts runs, or `not_shown_in_full`. That last one is approval-gate's card: it shows strings up to 256 characters, so a message (or any argument) longer than that is refused until the gate shows calls whole, and so, in practice, is a file, whose bytes rarely fit. A caller treats every reason alike: nothing was sent; ask the person, never retry the same call.

Each such write has a describe function, `<function>::describe`, that approval-gate calls to show the person one line: what the write does, in which chat or as which account, to whom, on which network, and every word it would send, quoted (`Send "On my way", with 0 attachments, in chat beeper:!abc:beeper.com (Ada, WhatsApp)`). It is built from the call's arguments alone and changes nothing.

**One exception: a plain text to the person's own chat.** Whoever runs the engine names the person's own chats in the hub's environment (`MESSAGES_OWN_CHATS`, chat ids separated by commas), never in a setting any caller could change. A plain text, no file, to one of those needs no approval, and only while the backend reports nobody else in it, checked at each send: a named chat that gains a member, or cannot be read, is refused like any other. That is how [`notify`](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) reaches the person. Members, polls, calls, edits and reactions there need the approval like anywhere else. `messages::chats::own-candidates` proposes chats that look like the person's own, to name; `messages::chats::own` lists the named ones and whether each holds only the person now.

**A person's pace.** Writes that reach people keep `sendsPerMinute` and `sendsPerHour` per network whoever calls, counted in iii's `state` worker so a restart does not reset them; past either, `TooFast` says when to try again. Sending is attempted once.

## Networks' terms

Some networks allow software to act for a person only through an official API, and some forbid it outright for personal accounts; reaching them through a bridge such as Beeper's, or through a person's signed-in web session, is against their terms and can get an account checkpointed, limited or closed. Telegram allows it with its own rules (consent for each action, no reading in secret). Writing at a person's pace, only what the person asked for, only to people they already talk to, keeps that risk low; it does not remove it.

**Privacy.** Other people's messages are private. The hub keeps them out of traces (`III_DISABLE_TRACE_PAYLOADS=1`, set by the worker itself whatever its environment says) and out of wide events, which carry backends, networks and counts only.

**Speech.** Voice notes arrive as attachments: transcribe one with `router::transcribe`; send one by passing what `router::speak` returns (Ogg/Opus) as the attachment.

## Adding a backend

A backend is a worker named `messages-<backend>` that serves every function `backendContracts("<backend>")` from `messages/backend` makes, internal, with the network's ids. The hub finds it by `messages-<backend>::accounts::list` in the engine's function list; nothing here changes. An operation its network cannot do still answers, with `NotSupported` and whether it needs another route or is not possible. It hands new, edited and deleted messages to `messages::backends::deliver` one at a time, through the engine (`{ dispatch: "remote" }`), with ids only and an `event_id` made from the change alone. The hub takes the backend from the engine's name for the calling worker (`messages-<backend>`) and refuses a call the engine names no worker for, or any other worker, so one backend cannot speak for another; it raises `messages::on-message` through the engine and fails, never swallows, when the engine did not take it, saying whether it may have landed (`NotRaised`, `landed`). The backend follows the events rule of [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service): what it handed over, and each event's attempts, live in iii's state; an event is recorded once and delivered at least once, raised again until the engine took it or, when it may have landed, until a number of attempts the backend's README names, then reported as `gave_up`. `backend-contract.json` says the same for a backend in another language. A backend's functions answer only the hub: wrap each with `onlyFromHub` from `messages/hub-only`, which refuses a call from any other worker by the engine's name for it (`MESSAGES_HUB_WORKER` in the backend's environment when the hub runs under another name), and agent-guard denies agents every `messages-*` backend function by default.

A backend not written in TypeScript (a phone app serving SMS) implements [`backend-contract.json`](https://github.com/JustYannicc/iii-workers/blob/main/workers/messages/backend-contract.json): every function's JSON Schemas as the engine registers them, the failures and how to return them, and the event call. `pnpm --filter messages contract` writes it from the code, and a test keeps them equal.

## Permissions

Reads, and the describe functions, are open to agents. Every write needs approval: keep the writes out of the agent's allowed functions, so approval-gate holds them for the person in its asking modes (their guard facts say `write`), and the person's allow leaves the receipt a write others see runs on. Leave them out of approval-gate's `always_ask`: in mode `full` that would also hold an agent's plain text to the person's own chat, which needs no approval (`notify` calls `messages::send` as a worker, which the gate does not hold). In mode `full`, or under an allow rule, nothing is held and no receipt is left, so such a write is refused with `NeedsPersonApproval` and nothing is sent. The event and `backends::deliver` are denied to agents.
