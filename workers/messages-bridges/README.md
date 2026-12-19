# messages-bridges

A backend of [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages) that reaches a person's own chats on WhatsApp, and on other networks as their bridges are added, through the bridges running on the same machine. Callers use `messages::*`; this worker answers behind it, and a person sees only the networks' names (a row "WhatsApp" on connect's page, accounts `bridges:whatsapp:…`). The bridges keep each network's session in their own database. How it works, for whoever runs it: the bridges are [mautrix](https://docs.mau.fi/bridges/) bridges beside a private [Matrix](https://spec.matrix.org) homeserver, and this worker reaches the homeserver as one Matrix account of its own and each bridge's provisioning API, on loopback only, with tokens it reads from iii's secrets for each request.

## Install

```sh
iii call compose::add worker=messages worker=messages-bridges worker=connect
```

The machine runs the rest, which the deployment provides:

- a Matrix homeserver (such as [Tuwunel](https://github.com/matrix-construct/tuwunel)) answering on loopback, federation off, registration closed, with one account for this worker;
- each network's mautrix bridge (bridgev2, such as [mautrix-whatsapp](https://github.com/mautrix/whatsapp)), its appservice registered with the homeserver, this worker's account its admin user, encryption off so messages reach the client-server API in plain text, and its provisioning API on loopback with a shared secret;
- the homeserver's access token and each bridge's shared secret in iii's secrets, readable by `messages-bridges`.

## Quickstart

1. Give the worker its environment (below) and start it beside `messages` and `connect`.
2. Sign WhatsApp in through connect's sign-in steps (below): a QR code to scan in WhatsApp's Linked devices, or a pairing code.
3. Then:

```sh
iii call messages::accounts::list
# { "accounts": [ { "id": "bridges:whatsapp:41790000009", "network": "WhatsApp", "status": "connected", … } ], "unanswered": [] }
iii call messages::chats::list '{"account":"bridges:whatsapp:41790000009"}'
```

## Configuration

Where the homeserver and bridges are, and which secrets hold their tokens, belong to the machine: they come from this worker's environment, never from a setting, since a setting could send a token elsewhere. Only loopback `http://` addresses are taken (`127.0.0.1`, `[::1]`, `localhost`); anything else stops the worker at start, saying why.

| Variable | What it is |
| --- | --- |
| `MESSAGES_BRIDGES_URL` | The homeserver, such as `http://127.0.0.1:6167` |
| `MESSAGES_BRIDGES_USER` | The worker's own Matrix account, such as `@iii:chats.example.org` |
| `MESSAGES_BRIDGES_TOKEN` | Where that account's access token is kept: `secret://NAME`, never the token |
| `MESSAGES_BRIDGES_NETWORKS` | Each bridge, space-separated, as `network\|provisioning-url\|secret://NAME`, such as `whatsapp\|http://127.0.0.1:29318\|secret://MAUTRIX_WHATSAPP_PROVISIONING`. `network` is the bridge's protocol id, as its portal rooms name it |
| `MESSAGES_HUB_WORKER` | The hub's worker name, when it is not `messages` |

Entry `messages-bridges` in iii's configuration worker; change it with `configuration::set`.

| Setting | Default | What it does |
| --- | --- | --- |
| `events` | `true` | Pass new messages on to `messages::on-message` |
| `syncSeconds` | `25` | How long one look's `/sync` waits at the homeserver for something new |
| `retrySeconds` | `15` | How long the worker waits before looking again after a look that did not end cleanly, or while events are off |
| `mostWaiting` | `100` | How many new messages may wait to be passed on at once; past it the sync token stays where it is |
| `raiseAttempts` | `5` | How many times a message may be passed on without knowing it arrived before it is given up as `gave_up` |
| `raisesPerLook` | `25` | How many waiting messages one look passes on at most |
| `mostAttachmentMegabytes` | `10` | The largest attachment handed over; the hub's own limit applies too |
| `stepWaitSeconds` | `20` | How long one sign-in step waits for the bridge before answering what is shown now again |

## Signing in through connect

Each network whose bridge `MESSAGES_BRIDGES_NETWORKS` names and a module in `src/networks/` describes is a service of its own for connect, `messages-bridges-<network>` named for the network ("WhatsApp"), each a suite of its own, registered as `auth: { type: "worker_steps", kept: "on_machine" }`: connect draws the steps, the session stays in the bridge's database on this machine, and connect keeps only the account's name and identity. A connect from before `worker_steps` answers the description as invalid input: the worker says so once, keeps serving everything else, and asks again every 10 minutes.

Connect alone calls the steps (`connect/worker-steps`; any other caller is `NotConnect`), each internal, never observable, denied to agents. Each names its row's `service`, which picks the network's bridge; a service with no bridge here is refused, and a sign-in answers only the row that started it:

- `messages-bridges::sign-in::step { service, account }` starts the bridge's login and answers `{ show: "qr", data, expires_at, sign_in_id }`, with `instead: { label, input: { use: "code" } }` when the network signs in with a pairing code too, which connect's page offers as a button. The same call with `sign_in_id` answers what is shown now, or the next QR code once the bridge rotates it (WhatsApp: the first lasts a minute, each next one 20 seconds), and `{ done: { id, name } }` once it is scanned: the login's id and the identity the network gives it (a WhatsApp phone number), which names the account.
- With `input: { use: "code" }`, the login is by pairing code instead: `{ ask: [{ name: "phone-number", kind: "phone" }] }`, then, with the number in `input`, `{ show: "code", code, expires_at }` to type into the phone.
- A bridge that gives up, or refuses, is `{ refused: { why } }` in plain words; a bridge that does not answer is `StepUnavailable`.
- `messages-bridges::sign-in::cancel { service, account, sign_in_id }` stops a login in progress at the bridge; `messages-bridges::sign-in::forget { service, account }` logs the account's login out at its bridge, which deletes the session.

A bridgev2 field is asked as `password` (a password or a token), `code` (a two-factor code), `phone` (a phone number) or `text`; a network's module may draw one of its fields otherwise. A choice (bridgev2's `select`) is asked as text, its choices named in the label, since connect's asked fields have no kind for a choice; an answer that is none of them is asked again. A network's module may refuse a field before it is shown (`refuseField`). A login that needs a browser (cookies, a webview) is refused in plain words; a module declaring `browserSignIn: { site }` is the seam for connect's browser step and web-sessions' hand-over once they exist. Whenever a sign-in ends without done (a refusal, a step connect cannot draw, a refused field), its login is stopped at the bridge first and the sign-in is forgotten: a later step of it answers `this sign-in ended; start again` and reaches the bridge no more.

What the person types goes into one request to the bridge and nowhere else: never a log, a wide event or iii's state. Once done, the worker keeps which login the account is (network and login id) in iii's state, scope `messages-bridges-accounts`, key `<service>/<account>`, so `forget` can log it out. When another of connect's names keeps the same login (the same person signed in twice, which connect then refuses), `forget` drops only that name and leaves the login to the account that has it.

### X

**Browser sign-in is unavailable in this version.** The X module selects the browser flow, but the worker cancels the login when the bridge asks for the browser step. Completing it requires Connect's browser step and a single-use hand-over from web-sessions to the pending bridge login.

For [mautrix-twitter](https://github.com/mautrix/twitter), use the network id `twitter` in `MESSAGES_BRIDGES_NETWORKS`. The hub names its accounts `bridges:twitter:<login>`. The Connect service and browser site both use `messages-bridges-twitter` so the bridge has its own session.

In the **web-sessions** worker's environment, add `"messages-bridges-twitter":"messages-bridges"` to the JSON object in `WEB_SESSIONS_SITE_OWNERS`. In `WEB_SESSIONS_HAND_OVER`, include the bridge's exact provisioning origin in the array for `messages-bridges`. The scheme, host and port must match. These settings reserve the site and limit where the hand-over can go. This worker does not yet register the site.

The intended flow opens X's own sign-in page in iii Browser. After the hand-over, the only field the X row accepts is the existing four-digit X Chat PIN, masked. Set up a new PIN in X itself. The bridge holds the session and X Chat keys, and the local homeserver stores readable message history.

## Checking the worker's own account

`messages-bridges::account::check` tells whoever runs the machine whether the homeserver still accepts the token this worker holds. The token is a secret only this worker resolves, so a check from outside cannot use it; this function asks for it. It is internal, any caller but an agent may call it (`callers: "any"`, so `iii call` reaches it), and agent-guard and `iii-permissions.yaml` deny it to agents.

```sh
iii call messages-bridges::account::check
# { "user_id": "@iii:chats.example.org", "ok": true }
```

It runs Matrix `GET /_matrix/client/v3/account/whoami` with the worker's own token, resolved from iii's secrets as for every other request. `ok` is true only when the homeserver answered and named the account `MESSAGES_BRIDGES_USER` names; a token of another account answers that account with `ok: false`, and a token the homeserver refuses (401 or 403) answers `{ "user_id": null, "ok": false }`. A homeserver that does not answer, a token that cannot be read from iii's secrets, an answer that is not whoami's, or a worker that is not set up on this machine is `BackendUnavailable`, whose reason names only which of those it was: never the token, a header, the address or the homeserver's own words.

## How it works: the model on Matrix

- **Accounts** are the bridges' logins (`GET /_matrix/provision/v3/whoami` per bridge): `<network>:<login id>`, with the bridge's state as `connected`, `connecting`, `needs_person` or `disconnected`.
- **Chats** are portal rooms: a room whose bridge info state event (`m.bridge`, or `uk.half-shot.bridge`) names its network, and, where the bridge splits portals per login, the login that holds it. Any other room (the bridge bot's management room) is no chat. Direct or group from the bridge info's room type; title from `m.room.name`, else the other members' names. Chats come from one filtered `/sync`; Matrix keeps no archive or low-priority inbox for them.
- **Messages** are `m.room.message` and `m.sticker` events: text, notices, images, video, audio and voice, files, locations. An edit (`m.replace`) changes the message it replaces; reactions (`m.reaction`) are put on what they react to; a redacted message is deleted, with nothing of it left. `from_me` is a message from the worker's own account or from the login's own ghost (sent from the person's phone).
- **Attachments** are fetched again from the message that holds them, through the homeserver's authenticated media API, and handed to the hub as bytes, which it puts into iii's storage for its caller.
- **Writes** go into the portal room as the worker's account, which the bridge passes on as the signed-in login: sending text, a file (uploaded to the media store first, the text its caption) or a reply; editing (`m.replace`); unsending (a redaction); reacting and taking a reaction away; marking read (read markers, sent on as a receipt).

| What a person does | Function | WhatsApp here |
| --- | --- | --- |
| See their accounts, chats, a chat, its history, one message | `messages::accounts::list`, `::chats::list`, `::chats::get`, `messages::list`, `messages::get` | API |
| Search messages for words | `messages::search` | API (words only) |
| Send text, a file, or reply | `messages::send` | API |
| Edit, unsend, react, mark read | `messages::edit`, `::delete`, `::react`, `::chats::mark-read` | API |
| Find someone to write to | `messages::people::search` | API |
| Open a photo, voice note or file | `messages::attachments::get` | API |
| Be told of a new message | `messages::on-message` (`new`) | API |
| Unsend for themselves only | `messages::delete` with `for_everyone: false` | route |
| Archive, mute, pin a chat, mark unread, rename a group, start a chat, make a group, add or remove people, leave, block, show typing, pin a message, polls, profile, calls, share a location, forward, admins, report | the functions of those rows | route |
| Post a story | `messages::stories::post` | — |

"route" answers `NotSupported` with `needs another route: the network's own app does it; this backend does not carry it`; "—" answers `not possible`.

## What a read hands over

Every read answers with other people's words, names and Matrix ids; people search answers their phone numbers. Whatever may call `messages::*` reads them: decide which agents may. The worker keeps them out of traces (`iii-effect/private`) and out of wide events, which carry counts, networks and codes only.

## Where things are kept

- Each network's session: on this machine, in the bridge's database.
- Message history: in plain text in the homeserver's database, since bridge encryption is off. The processes that read it are the homeserver, each bridge, and this worker; agents see only what `messages::*` reads return.
- This worker holds no session: only the homeserver's access token and each bridge's shared secret, read from iii's secrets for each request, never kept, logged or returned.

## New messages

The worker runs one look after another, each one call of `messages-bridges::events::look`: a `/sync` long-poll (filtered to message events) from the homeserver's token where the last look got to, waiting up to `syncSeconds`. Each new message in a portal room, not an edit, not from the bridge bot, is handed to `messages::backends::deliver` through the engine with ids only (`event_id` `new/<room>/<event>`), and the hub raises `messages::on-message`. Edits and redactions are not passed on; `messages::list` shows them.

It follows the events rule of [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service): the token, what waits and each event's attempts live in iii's state (scope `messages-bridges`, key `events`), so a restart neither raises again what was recorded nor loses its place; the first look is the starting point and raises nothing. Each try is claimed by compare-and-set immediately before its raise. An event the engine refused gets its try back; one that may have landed keeps it, and after `raiseAttempts` it is given up and reported as `gave_up`. Past `mostWaiting` the token stays where it is and the next look reads the same again (`full`). A room with more than 100 new messages in one sync is cut short by the homeserver (`cut_short`). A look that does not end cleanly is said once per change of what it fails with, and the next waits `retrySeconds`. Events are **recorded once and delivered at least once**: an observer deduplicates on `event_id`.

## Adding a network

A network's bridge serves its chats as soon as `MESSAGES_BRIDGES_NETWORKS` names it. A module `src/networks/<network>.ts`, listed in `src/networks/index.ts`, gives it a row on connect's page and its own choices: its row's name, which login flow a sign-in uses, how its asked fields are drawn, how long its codes last, what its own app does that this backend does not carry, and its ghosts' names.

## Answering only the hub

Every backend function refuses a call that does not come from the `messages` hub, by the engine's name for the calling worker: its handler's first statement is `yield* fromHub("bridges")`, before anything reaches the homeserver. A write others see is a send approved at the hub (`approvedBy`), so it asks nobody again. agent-guard denies agents every `messages-*` backend function and sign-in step by default, and `iii-permissions.yaml` denies each.
