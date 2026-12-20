# messages-bridges

A backend of [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages) that reaches a person's own chats on WhatsApp, and on other networks as their bridges are added, through the bridges running on the same machine. Callers use `messages::*`; this worker answers behind it, and a person sees only the networks' names (a row "WhatsApp" on connect's page, accounts `bridges:whatsapp:…`). The bridges keep each network's session in their own database. How it works, for whoever runs it: the bridges are [mautrix](https://docs.mau.fi/bridges/) bridges beside a private [Matrix](https://spec.matrix.org) homeserver, and this worker reaches the homeserver as one Matrix account of its own and each bridge's provisioning API, on loopback only, with tokens it reads from iii's secrets for each request.

## Install

```sh
iii call compose::add worker=messages worker=messages-bridges worker=connect
```

A network that signs in in a browser (X) needs [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) and iii's `browser` too: `iii call compose::add worker=web-sessions worker=browser`.

Compose starts a registry bundle in a VM by default. This worker needs the Matrix homeserver and bridge provisioning APIs on the host's loopback. If those services run in containers, publish their API ports on host loopback only. Install Node on the host and leave the working directory at the bundle root. In `worker-compose.yaml`, replace this container’s VM scripts with the host command below.

```yaml
scripts:
  run: node dist/index.js
```

Keep the generated `worker`, `version`, `start_after` and `environment` or `env_file` fields. Put the `MESSAGES_BRIDGES_*` values below in that container's environment. The worker accepts only `http://127.0.0.1`, `http://[::1]` or `http://localhost` URLs. Store actual access tokens and provisioning secrets in iii's secrets worker and pass their `secret://NAME` references here.

The machine runs the rest, which the deployment provides:

- a Matrix homeserver (such as [Tuwunel](https://github.com/matrix-construct/tuwunel)) answering on loopback, federation off, registration closed, with one account for this worker;
- each network's mautrix bridge (bridgev2, such as [mautrix-whatsapp](https://github.com/mautrix/whatsapp)), its appservice registered with the homeserver, this worker's account its admin user, encryption off so messages reach the client-server API in plain text, and its provisioning API on loopback with a shared secret;
- the homeserver's access token and each bridge's shared secret in iii's secrets, readable by `messages-bridges`; the shared secret of a bridge that signs in in a browser (X) readable by `web-sessions` as well, which sends the tab's cookies to that bridge with it.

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
| `MESSAGES_BRIDGES_NETWORKS` | Each bridge, space-separated, as `network\|provisioning-url\|secret://NAME`, such as `whatsapp\|http://127.0.0.1:29318\|secret://MAUTRIX_WHATSAPP_PROVISIONING`. `network` is the bridge's protocol id, as its portal rooms name it. A `NAME` here and in `MESSAGES_BRIDGES_TOKEN` starts with a letter or `_`, then up to 127 letters, digits, `_`, `.` or `-`, as web-sessions takes a hand-over's secret |
| `MESSAGES_HUB_WORKER` | The hub's worker name, when it is not `messages` |

Entry `messages-bridges` in iii's configuration worker; change it with `configuration::set`.

| Setting | Default | What it does |
| --- | --- | --- |
| `events` | `true` | Pass new messages on to `messages::on-message` |
| `syncSeconds` | `25` | How long one look's `/sync` waits at the homeserver for something new |
| `lookGapSeconds` | `1` | The least time from the start of one look to the start of the next, even when the homeserver answers at once |
| `retrySeconds` | `15` | How long the worker waits before looking again after a look that did not end cleanly, or while events are off |
| `mostWaiting` | `100` | How many new messages may wait to be passed on at once; past it the sync token stays where it is |
| `raiseAttempts` | `5` | How many times a message may be passed on without knowing it arrived before it is given up as `gave_up` |
| `raisesPerLook` | `25` | How many waiting messages one look passes on at most |
| `mostAttachmentMegabytes` | `10` | The largest attachment handed over; the hub's own limit applies too |
| `stepWaitSeconds` | `20` | How long one sign-in step waits for the bridge before answering what is shown now again |
| `sweepMinutes` | `30` | How often sign-ins nobody finished in time are let go of (ending what each started, by its id) and the sweep finds logins no account keeps, which it never logs out; it also runs when the worker starts |
| `reportMinutes` | `60` | How often connect is told again how each kept account's login is, beside telling it at once when that changes |
| `logoutSeconds` | `10` | How long a logout at a bridge (`forget`, or ending a login a sign-in left) waits for its answer; one that takes longer is not a sign-out, and the account stays kept for a retry |
| `foundSeconds` | `5` | How long finding the logins no account keeps waits for each bridge's list; a slower bridge is named in `unchecked`, so the account check always answers |

## Signing in through connect

Each network whose bridge `MESSAGES_BRIDGES_NETWORKS` names and a module in `src/networks/` describes is a service of its own for connect, `messages-bridges-<network>` named for the network ("WhatsApp"), each a suite of its own, registered as `auth: { type: "worker_steps", kept: "on_machine" }`: connect draws the steps, the session stays in the bridge's database on this machine, and connect keeps only the account's name and identity. A connect from before `worker_steps` answers the description as invalid input: the worker says so once, keeps serving everything else, and asks again every 10 minutes.

Connect alone calls the steps (`connect/worker-steps`; any other caller is `NotConnect`), each internal, never observable, denied to agents. Each names its row's `service`, which picks the network's bridge; a service with no bridge here is refused, and a sign-in answers only the row that started it:

- `messages-bridges::sign-in::step { service, account }` starts the bridge's login and answers `{ show: "qr", data, expires_at, sign_in_id }`, with `instead: { label, input: { use: "code" } }` when the network signs in with a pairing code too, which connect's page offers as a button. The same call with `sign_in_id` answers what is shown now, or the next QR code once the bridge rotates it (WhatsApp: the first lasts a minute, each next one 20 seconds), and `{ done: { id, name } }` once it is scanned: the login's id and the identity the network gives it (a WhatsApp phone number), which names the account.
- With `input: { use: "code" }`, the login is by pairing code instead: `{ ask: [{ name: "phone-number", kind: "phone" }] }`, then, with the number in `input`, `{ show: "code", code, expires_at }` to type into the phone.
- For a network that signs in in a browser (X), the first step answers `{ browser: { tab }, sign_in_id }`, a tab of iii's browser on the network's own sign-in page, which connect's page opens in iii's Browser panel. The same call with `sign_in_id` answers it again while the person signs in there, then the bridge's next step once the tab's cookies reached the bridge (X's PIN, as `ask`).
- A bridge that gives up, or refuses, is `{ refused: { why } }` in plain words; a bridge that does not answer is `StepUnavailable`.
- `messages-bridges::sign-in::available { service }` answers whether a sign-in of the row can start now, before anyone presses: `{ available: true }`, or `{ available: false, why }` with `why` in plain words the row shows in place of its start. It is false when the network's bridge does not list its ways to sign in within 1.5 seconds ("X can't be signed in on this machine right now; try again in a moment."), and, for a network that signs in in a browser (X), when the engine lists no `web-sessions::hand-over::start` ("X's browser sign-in isn't available on this machine right now."), no connected `browser` worker, or web-sessions' `accounts::can-sign-in` says iii's browser does not answer ("iii's browser isn't running on this machine right now, so X can't be signed in."), when web-sessions does not know the network's site or says it is not this worker's ("X's browser sign-in isn't set up on this machine yet."), or when the route the tab needs is down ("X's sign-in page can't be opened in iii's browser right now."). Every read runs at once and stays on the machine, so it answers well within the 3 seconds connect waits; a read that fails or takes longer than 1.5 seconds says nothing, so the row stays available unless one says it cannot.
- `messages-bridges::sign-in::cancel { service, account, sign_in_id }` stops a login in progress at the bridge; `messages-bridges::sign-in::forget { service, account }` logs the account's login out at its bridge, which deletes the session. A logout the bridge refuses, or does not answer within `logoutSeconds` (10 by default), is not a sign-out: `forget` fails with `StepUnavailable` and the account stays kept, so a retry can still end it. A 404 counts as signed out already only when the bridge's own list of logins (`/whoami`) no longer shows the login: mautrix answers 404 for a route it does not know too. Until the bridge answers, the account keeps the network's row, so no other account of that network can be added.

A bridgev2 field is asked as `password` (a password or a token), `code` (a two-factor code), `phone` (a phone number) or `text`; a network's module may draw one of its fields otherwise. A choice (bridgev2's `select`) is asked as text, its choices named in the label, since connect's asked fields have no kind for a choice; an answer that is none of them is asked again. A network's module may refuse a field before it is shown (`refuseField`). A login that needs a browser (cookies, a webview) is refused in plain words, unless its network's module declares `browserSignIn`: then its cookies step is handed over at web-sessions (below, for X). Whenever a sign-in ends without done (a refusal, a step connect cannot draw, a refused field), its login is stopped at the bridge first and the sign-in is forgotten: a later step of it answers `this sign-in ended; start again` and reaches the bridge no more.

What the person types goes into one request to the bridge and nowhere else: never a log, a wide event or iii's state. Once done, the worker keeps which login the account is (network and login id) in iii's state, scope `messages-bridges-accounts`, key `<service>/<account>`, so `forget` can log it out; which name holds each network is kept beside it, scope `messages-bridges-networks`, key `<service>`.

A live login is never replaced. The line between what the worker ends and what it leaves is whether one of its own sign-ins started the login and abandoned it: **a login a sign-in started and then abandoned is ended by its id, in the same flow that abandons it; anything else no account keeps is found and reported, never ended.** Nothing of a sign-in is kept in iii's state but a browser sign-in's hand-over (below): the id is the one the completed step or the background wait holds in the worker's memory.

- A network keeps one account here, and one name holds its claim (scope `messages-bridges-networks`, key `<service>`). A sign-in for another name of a network that has an account, or whose claim another name holds, is refused at its first step, before anything reaches the bridge. At done the network is claimed for the name by compare-and-set, so two names finishing at once are never both kept. `forget` lets the claim go and fails if it cannot, and the sweep lets go of a claim whose name keeps no account. A sign-in refused this way says, in connect's sentence for it: "<Network> keeps one account on this machine, and one is there already. Sign it in again, or remove it first, then connect again." Connect's own page refuses a second account before it reaches the worker, since the registration says each network keeps one (`accounts: "one"`).
- A sign-in for a name whose login is live is refused at its first step too: the bridge's own report of its logins (`/whoami`, the only request made, which starts nothing) shows it connected, connecting or in any state but needing the person. One whose login needs the person (logged out, bad credentials) or that the bridge no longer has may sign in again.
- At done, the new login is kept by compare-and-set on what the name had when the sign-in started. If a login was kept for the name meanwhile (another sign-in of it finished first), this one is refused and its login ended by its id. A login it replaces must still need the person. It is logged out first only while no other sign-in is at the bridge and no other name keeps it; otherwise, or when that logout gets no answer, it is left at the bridge, found, and the keep goes on.
- These flows end the login a sign-in started, by its id, before they answer: a cancel; a code asked for in place of the QR; a sign-in nobody finished in 30 minutes (let go of at the next step, or at the next sweep); a keep that fails or is refused. When connect refuses who a finished sign-in was, it calls `forget` for the name, which ends that login the same way. Letting go of a sign-in stops its process at the bridge, then waits up to 5 seconds for the bridge to answer its background wait, which notes a login the bridge finished as soon as the answer comes, even when it is let go of at that moment.
- Each bridge has one lock in the worker's memory, and every in-flow logout attempt and every keep there runs under it. Inside it, a logout goes ahead only while no other sign-in is at that bridge at all (running, ending, keeping, or with a wait or a submit outstanding) and no name keeps the login, read again at that moment: the same phone signing in again comes back under the same id, and a login left found is the safe side. A sign-in stays in memory, as ending, until its flow has settled.
- A logout the bridge does not answer is tried twice more, half a second apart, within the flow, each try under the lock and checked again. Then, or when another sign-in is at the bridge, the login is left at the bridge, and found.
- The sweep runs when the worker starts and every `sweepMinutes`. It logs nothing out. It finds the logins at the bridges that no name keeps and no sign-in in memory holds, and lets go of a network's claim whose name keeps no account. Before it, the sign-ins nobody finished in time are let go of, as above.
- A found login is never ended, whether the first sweep finds it or the hundredth. It is one made some other way; a kept name's login whose record was lost from iii's state; one a sign-in did not log out (its logout got no answer, or another sign-in was at the bridge); a login a replace at done left; one the bridge finished after a stop it never answered, when the scan came after the 5-second wait; one a submit finished at the bridge whose answer was lost on the way back; or one left by a worker that stopped mid-sign-in. `messages-bridges::account::check` lists each found login with its network and identity (below), and the sweep's log gives their count alone; removing one is for the person.
- One messages-bridges runs per engine. Its sign-ins live in its memory, so a second copy would take a sign-in in progress for one abandoned. The engine itself refuses a second connection under the same name in the same namespace; the worker does not check this itself.
- When another of connect's names keeps the same login (two names kept for one person before one network kept one account), `forget` drops only that name and leaves the login to the account that has it.

A QR code goes to connect as the bridge gave it, with the code flow offered beside it (`instead`) wherever the network has one. Connect checks it against what its page draws (`MOST_QR_BYTES`, 331 bytes of UTF-8): one too long takes `instead` when there is one, or is refused in connect's own words.

### X

For [mautrix-twitter](https://github.com/mautrix/twitter), use the network id `twitter` in `MESSAGES_BRIDGES_NETWORKS`. The hub names its accounts `bridges:twitter:<login>`. The Connect service and browser site both use `messages-bridges-twitter` so the bridge has its own session.

In the **web-sessions** worker's environment, add `"messages-bridges-twitter":"messages-bridges"` to the JSON object in `WEB_SESSIONS_SITE_OWNERS`. In `WEB_SESSIONS_HAND_OVER`, include the bridge's exact provisioning origin in the array for `messages-bridges`. The scheme, host and port must match. These settings reserve the site and limit where the hand-over can go. The worker registers the site (`messages-bridges-twitter`, on `https://x.com`) with web-sessions as it starts, when `MESSAGES_BRIDGES_NETWORKS` names a `twitter` bridge.

What the person sees: they press Connect on the X row. The row opens a tab in iii's Browser panel on X's own sign-in page (`https://x.com/i/flow/login`), and they sign in there, as X asks, with whatever second step X wants. Once X shows its home page (`https://x.com/home`), the tab closes and the row asks for their existing four-digit X Chat PIN, masked. The PIN goes to the bridge, and the account is connected. A person who has no X Chat PIN yet is told to set one up in X itself and sign in again.

How it works: the bridge's first step for X is a cookies step (mautrix-twitter's `cookies` flow). The worker hands it to `web-sessions::hand-over::start`, with the bridge's shared secret named by its `secret://` reference, never its value; the cookies the bridge names (`ct0`, `auth_token`), on the cookie domain the bridge gives one; X's sign-in page and home page; and the bridge's own submit of that step on its provisioning origin, with its `user_id` and the step's `txn_id`. Connect's page gets `{ browser: { tab } }` and asks for the next step until it answers something else. Each step reads `web-sessions::hand-over::status`: while it waits, the same tab again; once web-sessions has sent the cookies straight to the bridge, the step the bridge went on to (X's PIN), read again from the bridge by the cookies step's `txn_id`, since web-sessions hands back only the next step's type and top-level ids. That read is also how a network that finishes on the cookies alone gets its account: bridgev2 nests the finished login at `complete.user_login_id`, which web-sessions does not pass on. Neither this worker nor connect ever holds a cookie or the secret. The tab is not held to X's pages: the person may go anywhere in it, and only X's home page has its cookies read.

How it ends, in words connect shows as they are, with no error code or status in them (those go on the wide event):

- A tab web-sessions could not open: "X's sign-in page could not be opened in iii's browser just now; try again." when iii's browser or the person's route did not open it, or web-sessions did not answer; "X's browser sign-in is not set up on this machine yet." when trying again cannot help: web-sessions cannot read the bridge's secret, does not know X's site, or refuses this worker the site or the bridge's address.
- A tab that ran out of time (web-sessions' `sign_in_minutes`, 15 by default): "The X sign-in in the browser wasn't seen to finish; start again." One the person closed, or that iii's browser lost, which web-sessions cannot tell apart: "The X sign-in tab was closed, or iii's browser stopped, before X finished signing in; start again." One that left X's home page as its cookies were read, or lacked one: "…ended before X had finished signing in". Cancelled: "…was stopped".
- X refusing the cookies, told by the HTTP status the bridge answered (mautrix-twitter's own error codes have dots, such as `FI.MAU.TWITTER.BAD_COOKIES`, and web-sessions passes on only a code without them): 401, the cookies not taken, says to sign in to X there again; 403 says the account may be locked or suspended; 429 to wait a few minutes; 410 that the sign-in ran out of time or was stopped; 502 and 503 to start again in a moment. The same holds for the PIN.
- A hand-over web-sessions no longer holds (it restarted): "The X sign-in in the browser was lost when iii restarted; start again.", at once.

Each ends the login at the bridge. Cancelling, switching away and a sign-in nobody finished cancel the hand-over too, which closes its tab; cookies already on their way are waited for (up to 5 seconds), and a login the bridge finished with them is ended by its id. Each hand-over is kept in iii's state by its sign-in (its id, the network, and the bridge's login process and cookies step, nothing else): a worker that restarts mid-sign-in lets go of each one it left as it starts and on every sweep, cancelling it at web-sessions, which closes its tab before it can send cookies to a login nobody holds, stopping the bridge's login, and ending a login it finished by its id, never one a name keeps. A cookies step that asks what web-sessions cannot do (a script run on the page, a hidden page, a pattern to wait for, its own user agent, or a value from anywhere but a cookie, which is all web-sessions reads from a tab today) ends the sign-in in plain words before a tab opens, the field it named on the wide event.

The bridge holds the session and X Chat keys, and the local homeserver stores readable message history.

## Checking the worker's own account

`messages-bridges::account::check` tells whoever runs the machine whether the homeserver still accepts the token this worker holds. The token is a secret only this worker resolves, so a check from outside cannot use it; this function asks for it. It is internal and answers the command line alone: the caller the engine names `iii-cli:call`, which is how `iii call` (and `pnpm call`, which runs it) arrives at iii 0.28.0. Every other caller, another worker included, is refused before anything is read (`Refused`, 403, saying only that the command line alone may run it), since the answer names the logins found at the bridges and who they are. The contract says `callers: "any"` because `"app"` would refuse the command line; the handler does the refusing. agent-guard and `iii-permissions.yaml` deny it to agents as well. The name is a claim, as every worker name is: this keeps other workers out, not a process that registers as the CLI.

```sh
iii call messages-bridges::account::check
# { "user_id": "@iii:chats.example.org", "ok": true,
#   "found": { "count": 0, "logins": [], "unchecked": [] } }
```

It runs Matrix `GET /_matrix/client/v3/account/whoami` with the worker's own token, resolved from iii's secrets as for every other request. `ok` is true only when the homeserver answered and named the account `MESSAGES_BRIDGES_USER` names; a token of another account answers that account with `ok: false`, and a token the homeserver refuses (401 or 403) answers `{ "user_id": null, "ok": false }`. A homeserver that does not answer, a token that cannot be read from iii's secrets, an answer that is not whoami's, or a worker that is not set up on this machine is `BackendUnavailable`, whose reason names only which of those it was: never the token, a header, the address or the homeserver's own words.

`found` is apart from `ok` and never changes it: `ok` says only whether the homeserver accepts the token. `found` lists the logins at the bridges that no account keeps and no sign-in in the worker's memory holds, each as `{ network, login, identity }`, where `identity` is who the bridge says the login is (its remote name, such as a phone number, else its id), with their `count`. `unchecked` names each network whose bridge, or iii's state, did not answer within `foundSeconds`, so it was not looked at. The token is checked first, so a bridge that stalls never keeps `ok` from coming back. The worker never ends a found login; removing one is for the person, from a page to come. Identities appear only in this answer: the function's wide event and the sweep's log carry the count alone, and failures never name a login.

## How it works: the model on Matrix

- **Accounts** are the bridges' logins (`GET /_matrix/provision/v3/whoami` per bridge) that an account signed in through connect keeps here: `<network>:<login id>`, with the bridge's state as `connected`, `connecting`, `needs_person` or `disconnected`. A login no account keeps (a found login) is never served: it is no account of the hub's, its chats are none, a message in them is never taken by a look or raised, a send to one is refused, and a call naming its account (a chats list or search narrowed to it, a person search, starting a chat, and the rest) is refused as an account this backend never gave out (404). It shows only in `messages-bridges::account::check`'s `found`. When iii's state cannot say which logins are kept, none is offered (the look ends with `accounts_unread` and takes nothing).
- **Connect is told how each kept account is** (`connect::accounts::report`), since connect cannot see the bridge: a login the bridge reports as needing the person (logged out, bad credentials), or no longer has, is not ok with `kind: "sign_in_again"`, and connect's row asks for a sign-in; any other state is ok. Each account is told once per change, seen by a status read (the hub's accounts list, and each sweep), and again every `reportMinutes`; never per message. A change is judged against what connect shows: a sign-in this worker finishes for the account makes connect show it connected, so a death after it is told at the next read; `forget` clears what connect was told, so the account is told afresh. A bridge that does not answer has nothing told of its accounts, so connect's row stays as it was. The report names the row's service and account and nothing of who the login is. One connect did not take is said once per change and told again on the next read.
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

The worker runs one look after another, each one call of `messages-bridges::events::look`: a `/sync` long-poll (filtered to message events) from the homeserver's token where the last look got to, waiting up to `syncSeconds`. The next look starts no sooner than `lookGapSeconds` after this one started, so a homeserver that answers at once is never asked in a loop. Each new message in a portal room, not an edit, not from the bridge bot, is handed to `messages::backends::deliver` through the engine with ids only (`event_id` `new/<room>/<event>`), and the hub raises `messages::on-message`. Edits and redactions are not passed on; `messages::list` shows them.

What a sign-in does to new messages:

- As an account signs in, its bridge copies each chat's recent history into the homeserver (backfill), where the hub's reads (`messages::list`, `::chats::list`) find it.
- Only messages sent from the sign-in on are raised as new. The keep records when it signed in (`kept_at`, beside its login in scope `messages-bridges-accounts`), and a look passes over anything in that account's rooms sent before then. It doesn't wait and isn't given up, and the token moves past it. The look counts what it passed over in `older`, a count only.
- While the account stays kept, a sign-in again that keeps the same login (a login that needed the person, signed in anew) keeps the earlier `kept_at`, so messages sent while it needed the person that no look has taken yet (a look that was failing meanwhile, say) are still raised. A sign-in as another login for the name brings history of its own, and draws a new line at that sign-in. Removing the account (`forget`) deletes its record, so a later sign-in, even of the same login, draws a new line at that sign-in.
- An account kept before keep times were recorded has no `kept_at`. It gets its line at the first look that sees it without one: the time taken before that look's sync, so a message arriving while it waits is raised, written into its record by compare-and-set only while the record still has none, so an existing `kept_at` is never moved. If the write fails, the look uses that time for its pass and tries again with the same time on the next. From then on it is like any other account: a later backfill of older history is passed over, and a restart loses nothing. The known cost: on the one start where such an account first gets its line, messages sent while the worker was down before that start are passed over, once.
- The line is a stored time (or, for that first look, the time taken before its sync), never when a look's answer came back, so nothing is passed over for how long a look waited.

It follows the events rule of [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service): the token, what waits and each event's attempts live in iii's state (scope `messages-bridges`, key `events`), so a restart neither raises again what was recorded nor loses its place; the first look is the starting point (where the homeserver's token is now) and raises nothing. Each try is claimed by compare-and-set immediately before its raise. An event the engine refused gets its try back; one that may have landed keeps it, and after `raiseAttempts` it is given up and reported as `gave_up`. Past `mostWaiting` the token stays where it is and the next look reads the same again (`full`). A room with more than 100 new messages in one sync is cut short by the homeserver (`cut_short`). A look that does not end cleanly is said once per change of what it fails with, and the next waits `retrySeconds`. Events are **recorded once and delivered at least once**: an observer deduplicates on `event_id`.

## Adding a network

A network's bridge serves its chats as soon as `MESSAGES_BRIDGES_NETWORKS` names it. A module `src/networks/<network>.ts`, listed in `src/networks/index.ts`, gives it a row on connect's page and its own choices: its row's name, which login flow a sign-in uses, how its asked fields are drawn, how long its codes last, what its own app does that this backend does not carry, its ghosts' names, and, for a network that signs in in a browser, the site web-sessions keeps for it (`browserSignIn`: its id, origins, pages, and the page it shows signed in).

## Answering only the hub

Every backend function refuses a call that does not come from the `messages` hub, by the engine's name for the calling worker: its handler's first statement is `yield* fromHub("bridges")`, before anything reaches the homeserver. A write others see is a send approved at the hub (`approvedBy`), so it asks nobody again. agent-guard denies agents every `messages-*` backend function and sign-in step by default, and `iii-permissions.yaml` denies each.
