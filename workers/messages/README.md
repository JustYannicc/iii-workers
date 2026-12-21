# messages

One door to a person's own chats on every network: accounts, chats, messages, people, attachments, read state, sending, reacting, editing and deleting, and every new message as an iii event. Each network sits behind it as a backend, a worker named `messages-<backend>`, the way providers sit behind iii's `llm-router` and `judge`: a caller uses `messages::*` and never learns which backend answered. It acts as the person, on their own accounts, not as a bot.

**Reads are open to agents by default: an agent sees what the person sees,** every chat, message, person and file on every account. Writes are not: everything another person would see runs only on the person's approval of exactly that call ([Writes show what they do](#writes-show-what-they-do)). Leave the hub out of an agent's reach (agent-guard, approval-gate's `never`) where it should not read the person's chats.

[`messages-beeper`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages-beeper) is the first backend: through Beeper Desktop it reaches every network the person has connected there (WhatsApp, Signal, Telegram, Instagram, Messenger, X, LinkedIn, Discord, Slack, Google Messages for SMS and RCS, iMessage on a Mac).

**Beside iii's own `whatsapp`, `slack` and `telegram-bot`.** iii's `whatsapp` worker, in its linked-phone mode, is the person's own WhatsApp account, paired as a linked device; its Cloud API mode is a business number, not the person. `slack` acts as a bot, or as a person with a user token. `telegram-bot` is a bot that talks to an agent, never the person's own Telegram. Each has functions of its own and none answers for every network, so `messages` is the layer, and these sit beside it. iii's `whatsapp` is not a backend of this layer: a `messages-whatsapp` worker serving the backend contract by calling it needs it to hand over what a received photo needs to be downloaded and which message a reaction is on, and it hands over neither. Where it does, WhatsApp works with or without Beeper, behind the same functions.

## Install

```sh
iii call compose::add worker=messages worker=messages-beeper worker=connect
```

It needs iii's `storage` worker for files and `cron` for the hourly sweep of received files. The message history is **off unless `MESSAGES_DATABASE` names a connection** in the hub's environment ([Message history](#message-history)); off, nothing reaches the `database` worker. To turn it on, it needs iii's [`database`](https://github.com/iii-hq/workers/tree/main/database) worker with a PostgreSQL connection of that name in the deployment's `database` configuration, and `cron` for the backfill. The hub creates its tables in that database's search path once the database answers; it starts and serves without it ([When the history is unavailable](#when-the-history-is-unavailable)):

```yaml
databases:
  messages:
    url: ${MESSAGES_POSTGRES_URL:postgres://messages@localhost:5432/messages}
```

With the history on, start the `database` worker with `III_DISABLE_TRACE_PAYLOADS=1` in its environment: every message the hub stores passes through its calls as a parameter, and without it iii's SDK copies them into the engine's traces ([Message history](#message-history)).

## Quickstart

With a backend running and its account connected (see its README):

```sh
iii call messages::accounts::list
# { "accounts": [ { "id": "beeper:whatsapp", "network": "WhatsApp", "status": "connected", … } ], "unanswered": [] }

iii call messages::chats::list unread_only=true limit=5
# { "chats": [ { "id": "beeper:!abc:beeper.com", "title": "Ada", "network": "WhatsApp", "unread_count": 2, … } ], "has_more": true, "older": "eyJiZWVwZXIiOi…", "unanswered": [] }

iii call messages::chats::get chat='beeper:!abc:beeper.com'
# { "chat": { … }, "shown": { "to": "Ada", "network": "WhatsApp", "from": "+15550199 (beeper:whatsapp)", "recipients": "Ada (+15550100)" } }

iii call messages::send chat='beeper:!abc:beeper.com' to=Ada network=WhatsApp from='+15550199 (beeper:whatsapp)' recipients='Ada (+15550100)' text='On my way'
# NeedsPersonApproval, reason "not_through_harness": a write others see runs only on the person's
# approval of an agent's call, which a call from the command line never carries

iii call messages::notes::send text='The parcel came'
# { "chat": "beeper:!self:beeper.com", "message": "…" }: to the person's own chat, no approval
```

## Configuration

The hub's environment, set by whoever runs the engine where the hub starts. Any caller of `configuration::set` can change a setting, and each of these decides where a write may leave out who receives it, which stored files may go to someone else, or where other people's files land, so none is a setting:

| Variable | Unset | What it does |
| --- | --- | --- |
| `MESSAGES_OWN_CHATS` | no chat | The chats named as the person's own, chat ids separated by commas ([below](#writes-show-what-they-do)) |
| `MESSAGES_FILE_BUCKETS` | no bucket: every write with a file is refused, naming the variable | The buckets in iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage) worker a write may send a file from, separated by commas. A file elsewhere is refused, so an agent cannot send whatever storage holds |
| `MESSAGES_ATTACHMENTS_BUCKET` | no bucket: `messages::attachments::get` is refused, naming the variable | The bucket `messages::attachments::get` puts received files into. It must exist in `storage`. Name it in `MESSAGES_FILE_BUCKETS` too for a received file to be sent on |
| `MESSAGES_DATABASE` | unset: history off | The `database` worker's connection the message history is kept in. Unset, empty or only spaces, the history is off and the hub never calls the `database` worker. Set, the hub starts without the database and uses it once it answers; a name the worker has no connection for leaves the history unavailable, never another connection |

A typical hub runs with `MESSAGES_ATTACHMENTS_BUCKET=messages` and `MESSAGES_FILE_BUCKETS=messages`.

Entry `default-messages` in the default Compose namespace (`messages` when started directly) for the rest. Change it with `configuration::set`; the next call uses the new value.

| Setting | Default | What it does |
| --- | --- | --- |
| `attachmentHours` | `24` | How long a file `messages::attachments::get` put into storage stays there; the hourly sweep deletes it after that |
| `backfillDays` | `90` | How far back the backfill pages a chat's history into the store; a reader paging `messages::list` further back still reads older pages through the backend |
| `backfillPages` | `10` | How many backend pages (of an account's chats or a chat's history) one backfill run asks for, every 10 minutes; `0` turns the backfill off |
| `historyPage` | `50` | How many messages one page of `messages::list` holds |
| `historyRetrySeconds` | `5` | The first wait before trying again to create the history's tables when the database did not answer; it doubles each try |
| `historyRetryMostSeconds` | `300` | The longest of those waits |
| `historyGaps` | `1000` | How many chats may wait for their history to be read again after messages arrived while it was unavailable; past it, a delivery in another chat is not raised and its backend hands it over again |
| `historyGapDeletions` | `100` | How many deleted messages of one chat the hub remembers (ids only) while the history is unavailable; past it, a deletion in that chat is not raised and its backend hands it over again |
| `backendSeconds` | `30` | How long the hub waits for a backend before saying it is unavailable. A send that times out may still have gone out: check with `messages::get` before sending again |
| `mostFileMegabytes` | `10` | The largest file, in MiB, the hub moves between storage and a backend either way; storage takes at most 10 MiB through the engine |
| `sendsPerMinute` | `6` | The most writes to people per account in a minute, whoever calls |
| `sendsPerHour` | `60` | The same, per hour |

## What a person can do, and how

Every row is something a person does in a network's own app, with the function for it, for each network reached through `messages-beeper`. **API**: through Beeper's API. **route**: Beeper's API cannot, another route can (the network's own app, its own pages through web-sessions, its own API, the backend's own app); the function exists and refuses with `NotSupported`, `route: another_route` and a reason naming that route (`needs another route: the network's own app …`). **—**: not possible for that network; the function refuses with `route: not_possible` and why (`not possible: …`). A network's limits are read from the chat itself, so an edit Reddit or SMS cannot make is refused before anything is sent.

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
| Archive, mute, pin a chat, rename a group, make messages disappear | `messages::chats::arrange`, `::update` | API | API | API | API | API | API | API | API | API |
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
| Call | `messages::calls::start` | route | route | route | route | route | — | route | — | route |
| Share a location | `messages::locations::share` | route | route | route | route | — | — | — | — | route |
| Forward a message | `messages::forward` | route | route | route | route | route | route | route | — | route |
| Make someone a group admin, or not | `messages::chats::admins` | route | route | route | route | — | — | route | — | — |
| Report a message or a person | `messages::report` | route | route | route | route | route | route | route | route | route |
| Back up their chats | `messages::backups::create` | route | route | route | route | route | route | route | route | route |
| Link another network account | `messages::accounts::link` | route | route | route | route | route | route | route | route | route |
| **Through the API / needs another route / not possible** |  | **18 / 15 / 2** | **18 / 15 / 2** | **18 / 16 / 1** | **18 / 15 / 2** | **18 / 11 / 6** | **18 / 10 / 7** | **18 / 14 / 3** | **17 / 9 / 9** | **17 / 11 / 7** |

¹ within 15 minutes. ² in encrypted chats only. ³ within 60 minutes. ⁴ through a `linkedin` worker on the person's signed-in web session.

Writes another person sees are in the table as what the route can do; each runs only on the person's approval of exactly that call, `messages::send` to the person's own chat included, as [Writes show what they do](#writes-show-what-they-do) says.

## Functions

| Function | For |
| --- | --- |
| `messages::backends::list` | The backends running, with the networks each reaches, and whether the message history is available (`history`) |
| `messages::accounts::list` | Every account on every network, with whether it works |
| `messages::chats::list`, `messages::chats::get` | Chats, newest activity first, and one chat |
| `messages::list`, `messages::search`, `messages::get` | History, search, one message |
| `messages::send`, `messages::edit`, `messages::delete`, `messages::react` | Write in a chat |
| `messages::chats::start`, `messages::chats::create` | A new direct chat or group |
| `messages::chats::update`, `messages::chats::mark-read` | A group's name, description and disappearing timer; marking read, which the others may see |
| `messages::chats::arrange`, `messages::chats::mark-unread` | Archiving, muting, pinning a chat, low priority; marking unread: only the owner sees them |
| `messages::chats::members`, `messages::chats::admins`, `messages::chats::leave`, `messages::people::block`, `messages::typing`, `messages::pin`, `messages::polls::create`, `messages::profile::update`, `messages::calls::start`, `messages::locations::share`, `messages::forward`, `messages::report`, `messages::stories::post` | The rows above |
| `messages::accounts::link`, `messages::backups::create` | The rows above that no backend's API takes part in: the hub refuses each itself, naming the route |
| `messages::attachments::get`, `messages::files::get`, `messages::people::search` | A file put into storage; what storage has for a file a write sends; people to write to |
| `messages::chats::own`, `messages::chats::own-candidates` | The chats the person named as their own; chats that look like theirs, to name |
| `messages::notes::send` | Tells the person something: a plain text to their own chat; reaches nobody else, so no approval |
| `messages::on-message` | Event: a message arrived, was edited or deleted, ids only, delivered at least once (deduplicate on `event_id`). Private: only messages calls it, others observe it |
| `messages::backends::deliver` | How a backend hands over one event; the hub raises it through the engine. Internal |

**Files.** A file goes through iii's `storage` worker, never through a call: `messages::attachments::get` puts what someone sent into the bucket `MESSAGES_ATTACHMENTS_BUCKET` names (under `attachments/`, keyed by the attachment, so fetching it again replaces it) and answers with `file: { bucket, key, etag }`, its name, type and size as storage has them. A write that sends a file (`send`'s `attachment`, `stories::post`, `profile::update`'s `photo`) names it by that `file`, etag included, with `file_name`, `mime_type` and `size_bytes` beside it; for a file another worker put there, `messages::files::get` gives the `file`, `mime_type` and `size_bytes` to pass, refusing a file no write may send (a bucket not named, or larger than `mostFileMegabytes`). The etag pins the file: it is among the arguments the person approves, so an approval is of one object, not of whatever later sits under its key. At the send the hub reads the object's metadata (`storage::headObject`) and refuses with `NotWhatWasShown`, naming the field, when its etag, type or size is not what the call carries; then it reads the bytes and refuses the same way when storage gives them under another etag (the object was replaced in between) or at another size. It reads only from a bucket `MESSAGES_FILE_BUCKETS` names and only up to `mostFileMegabytes`, then hands the bytes to the backend; nothing is sent on a refusal. The approval card shows the call's name, type and size, which are what storage has once the checks pass. Agents cannot write to storage (agent-guard denies `storage::*`), so an agent sends a file some worker put there: one `messages::attachments::get` or `media::download` gave.

**The sweep.** Every hour, on iii's `cron`, the hub deletes the objects under `attachments/` in the `MESSAGES_ATTACHMENTS_BUCKET` bucket last written more than `attachmentHours` ago, and nothing else in any bucket; `messages::attachments::sweep` with `{}` runs it now. A file fetched again is written again, and its time starts over. It lists a page at a time and deletes that page's files before the next; a page it cannot list fails the run, which the next hour runs again, and a single file it cannot delete is counted on the run's wide event while the rest go on. Copy a file elsewhere to keep it.

**Ids.** Accounts, chats and attachments carry their backend: `beeper:whatsapp`, `beeper:!abc:beeper.com`. Messages are named with their chat and people with their account, so theirs are the network's own. A call that names no account asks every backend at once; one that cannot answer is listed under `unanswered` with why, and with the cursor that asks it again where it was. `has_more` speaks only for those that answered.

**Paging.** `older` pages back until no backend that answered has anything more; a chat's history also gives `newer`, and its `has_more` is about the direction paged. A cursor of `messages::chats::list` holds each asked backend's own cursor; one that holds no page of the backend a call names is refused with `BadId`. There `limit` counts per backend asked, and order by time holds within a page. With the history on, `messages::list` and `messages::search` page the store instead: their cursors name a place in it (a time and a row), `limit` counts in all, and the order by time holds across pages.

## Message history

**The history is off unless the hub's environment sets `MESSAGES_DATABASE` to a connection name.** It is environment, never a setting: a setting could turn it on or point it at another database. Off, the hub builds none of it: no SQL client, no tables, no backfill on `cron`, and not one call to the `database` worker, so no search words, sender, account or chat id is ever bound into a statement. Off, each function does this:

| Function | While the history is off |
| --- | --- |
| `messages::list` | Answers through the chat's backend and keeps nothing. Its cursors hold the backend's own under the backend's name and page only a chat of that backend; any other cursor is refused with `BadId` |
| `messages::get` | Answers through the backend and keeps nothing |
| `messages::search` | Asks each backend's own search (one when an account or chat is named) and joins their answers, newest first; a backend that cannot answer is listed under `unanswered`, and the cursor holds each backend's own |
| `messages::backends::deliver` | Raises `messages::on-message` as always, and keeps nothing: no row, no gap |
| `messages::chats::list`, `messages::accounts::list` | Answer as always and record nothing |
| `messages::history::backfill` | No cron trigger runs it; a call fails as `BackendUnavailable` (`backend: "history"`, reason `history is off: MESSAGES_DATABASE is not set`) without touching the database |
| `messages::backends::list` | `history` is `{ "available": false, "reason": "history is off: MESSAGES_DATABASE is not set" }` |

`history` in `messages::backends::list` keeps one shape, `{ available: boolean, reason?: string }`, on, off and unavailable alike, so a check can read `available: false` and its reason.

With `MESSAGES_DATABASE` set, the hub keeps the history of every chat in its own store, a PostgreSQL database on iii's `database` worker, and that store is what `messages::list`, `messages::get` and `messages::search` answer from. It is filled three ways:

- **What arrives.** Before it raises `messages::on-message` for a new or edited message a backend handed over, the hub fetches that message once from the backend (its `get`) and stores it; a deleted message keeps its row with its text, reply, reactions and attachments gone. PostgreSQL keeps an edited or deleted text's old row version until vacuum reclaims it, and its bytes can stay in the data files and the write-ahead log until they are overwritten. A row the store refuses fails the delivery as `NotRaised` (`code: "not_stored"`, `landed: "no"`), so the backend hands it over again; a store that is unavailable leaves a gap instead ([below](#when-the-history-is-unavailable)). If the backend returns `Refused` or `NotSupported` when the hub fetches an incoming message, the hub raises the event without storing the message. The event itself stays ids only.
- **What is read.** A chat the store has never read goes through its backend once, at the first `messages::list`, or `messages::search` naming that chat, and what came back is kept. Paging `messages::list` back past what the store holds reads the backend's next pages (three at most a call) from the cursor the store keeps, and keeps them. `messages::get` asks the backend only for a message the store lacks or holds as pending, and keeps the answer; when the backend cannot answer, the stored copy stands.
- **The backfill.** Every 10 minutes on iii's `cron` (`messages::history::backfill` with `{}` runs it now) the hub records the accounts every running backend reports, pages the chat list of each account it has not listed to the end, then pages back one page of each chat whose history it has not read to the end, newest activity first, until `backfillPages` backend pages are spent. Each next run resumes from the cursors in the store. A chat stops at `backfillDays`; `messages::chats::list` and `messages::accounts::list` record what they see too.

What the store holds: the accounts and chats seen (ids as `<backend>:<network id>`, network, latest activity, how far each history was read and the backend's cursor to read on), and each message (its chat and id, account, sender's id and name, text, kind, when it was sent, edited and deleted, reactions, the attachments' ids and metadata, and the whole message as the backend gave it). Search runs on a `tsvector` of the text (PostgreSQL's `simple` configuration, accents taken off first) under a GIN index: every word given must be in the message, matched by whole word, case and accents aside; `from`, `after`, `before`, `media` and one account or chat filter beside it. `media: "link"` means text with an `http` address in it.

What that means for a caller: **search finds only what the store has**, the messages that arrived while the hub ran and the history the backfill or a reader paged in, not the network's whole history. A message changes in the store only when its backend hands over its edit or deletion (`messages-beeper` hands over new messages only, so an edit or unsend made there does not reach the store), and `unanswered` is always empty for `messages::search`.

**This is other people's messages, kept in plain text.** The store holds other people's message text, names, handles and phone numbers as their messages carry them, unencrypted, in the PostgreSQL database the deployment names, on the machine that runs it and in its backups wherever they reach. Give the connection's role that database alone. When PostgreSQL refuses a write, its error can quote the row, text included: the hub's failures name only the kind of refusal, but the `database` worker logs the error it got. The `database` worker can read all of it, and so can any worker that can call `database::query` on the `messages` connection, beside this layer; reads through this layer stay open to agents as before ([Permissions](#permissions)). Nothing is ever removed from the store but the content of a deleted message: to forget it all, stop the hub and drop its tables (`accounts`, `chats`, `messages`, `messages_migrations`).

### When the history is unavailable

The hub starts and serves whether or not its database answers: down, slow to come up after a reboot, or mid-restore. It creates its tables in the background, trying again after `historyRetrySeconds`, doubling each try up to `historyRetryMostSeconds`, and uses the store only once that worked. The history counts as unavailable until then, and again whenever a statement fails because the database cannot be reached or used (no connection, a timeout, a lock wait, a refused login or permission, a write with no answer); the next statement that works makes it available again. `messages::backends::list` says which in `history`: `{ "available": true }`, or `available: false` with a `reason` naming the connection and the kind of failure only (`history unavailable on connection "messages": the database refused it (ConnectionError)`), never PostgreSQL's own words, which can quote a row. A connection name the `database` worker does not have is unavailable the same way, tried again with the same backoff; the hub never falls back to another connection. The same holds for every failure, log line and wide event below.

What each function does meanwhile:

| Function | While the history is unavailable |
| --- | --- |
| `messages::list` | Answers through the chat's backend and keeps nothing. Its cursors hold the backend's own under the backend's name and page only a chat of that backend, as `BadId` refuses any other; a page begun that way pages on through the backend after the store is back. A cursor the store gave fails as `BackendUnavailable` (`backend: "history"`) until it is back |
| `messages::get` | Answers through the backend and keeps nothing |
| `messages::search` | Fails as `BackendUnavailable` (`backend: "history"`, reason `history unavailable: …`): only the store can search across chats |
| `messages::backends::deliver` | Raises `messages::on-message` all the same, so live delivery goes on, and records a **gap** for the chat in iii's `state` (scope `messages.history-gaps`): the earliest time to read again from and the ids of messages deleted meanwhile, ids only. A chat has one gap, merged to the earliest time. A gap that cannot be kept (state refuses it, `historyGaps` chats already wait, or `historyGapDeletions` deletions in that chat) fails the delivery as `NotRaised` (`not_stored`, `landed: "no"`), so the backend hands it over again and nothing is dropped unsaid |
| `messages::chats::list`, `messages::accounts::list` | Answer as always; what they saw is not recorded, and the next listing or backfill records it |
| `messages::history::backfill` | Pauses (its wide event says `history_away`) |

**Gap, not a failed delivery.** Failing every delivery while the database is away would stop live delivery for as long as it is away, and leave each backend holding and retrying everything; a gap costs one small record per chat and lets observers carry on. Once the store is back (and at once when the tables were just created and gaps wait), the backfill reads each gap again first: its chat's backend, newest first, down to the gap's time (or `backfillDays`, whichever is later), within `backfillPages`, keeping what it reads; then it takes the content of the deleted messages out of the store and clears the gap. A gap it did not finish keeps the backend's cursor and goes on at the next run; one a delivery changed meanwhile is read again whole. What was edited while the store was away is read again in its latest form. Counting the gaps against `historyGaps` lists them, which is not atomic: deliveries in different chats at the same moment can pass it by a few.

## Writes show what they do

The approval summary replaces UUIDs in sender, recipient, chat and message identifiers with stable references such as `#7f04d22a10b3`. This distinguishes accounts and contacts that share a display name. When a network uses a UUID or an id as a name, the chat title falls back to the other participants’ names. Generated titles fit the approval card’s 256-character limit. An unnamed participant appears as, for example, “a Signal contact”. History reads omit generated sender labels from older messages. A stored message has no network name, so a real name with the same wording can also be omitted. The sender id stays intact. Reads leave the row alone. A deletion writes the cleaned sender back with the rest of the stripped message.

For a write by person id, copy the person from `messages::people::search`. A generated name such as “a contact” or “a Signal contact” without `name_lookup` fails input validation before the hub spends an approval. This includes a recipient label copied with its handle. Callers receive `CallFailed` with code `invalid_input`. Search again and copy `name` and `name_lookup` from the result. Starting a chat by phone, email or username without an id still goes through approval and needs no directory lookup.

The search returns the query in `name_lookup` when it generates a name or the directory name looks like a generated label. Terms longer than 256 characters arrive as a list of consecutive parts so the approval card shows the whole term. Pass the string or list unchanged alongside `id` and `name` on a write. The hub repeats the search and checks the exact id, the display name and the lookup. A real name such as “A Contact” stays searchable by name. The lookup term stays out of the backend write. The call still carries the full id in `shown.from`, and the hub checks that exact id before dispatch. The reference is for display only.

Every write names, besides the chat's or account's id, who it is about, the `network`, and `from`, which of the person's accounts sends it: the account's own number or handle as its backend gives it in `messages::accounts::list` (its `self`), with the account's id in brackets beside it (`+15550199 (beeper:whatsapp)`), else the id alone. It is always named, so the line keeps its shape when a second account of the network arrives. The hub checks `from` on the id, which must be exactly the sending account's, the chat's own account for a write in a chat: two accounts that show the same name (two numbers of one person's, or two accounts with no number or handle, named only by the person's name) differ there. A name beside the id must be the one the backend gives that account; reading it is the only reason a write in a chat asks the backend for its accounts, so a `from` of the id alone goes on while the accounts list does not answer, and `messages::chats::get` then gives the id alone. A write as an account reads the accounts list anyway, since it must find that account there. `from` is not who sent a message: `messages::search`'s `from` filters by that, and `messages::forward`'s `from_chat` is the chat the message is forwarded from. A write in a chat names `to` (the chat's title) and `recipients`, who receives it: for a direct chat the other person's name and handle or number as the network shows it (`Ada (+15550100)`), for a group how many are in it besides the account and up to the first ten by name and handle (`a group of 12 besides the account: Ada (@ada), Grace (+1…), and 10 more`). Names collide across networks and within one; the handle or number is what tells them apart. `messages::chats::get` gives `to`, `network`, `from` and `recipients` as `shown`, to pass on as they are. A write as an account names a `name` beside every person's id. That is what the person approving it reads, with the text and every file's name, type and size, and once the person has approved, the hub checks each against the chat, the account, storage and the network's own directory before anything is sent: a mismatch, or an id that no longer resolves to the name shown, is refused with `NotWhatWasShown`, naming the field, with ids only in its message. `recipients` may go unsaid only in a chat named as the person's own that holds nobody else (below); anywhere else leaving it out is refused the same way. Each write tells the rules guard it writes.

**Everything others see runs on the person's approval of exactly that call.** Sending someone something is treated like spending, through [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval): the write acts only on a receipt approval-gate keeps when the person allows exactly that call, with exactly those arguments, and spends it once. Stock approval-gate keeps no receipts (person-approval's README says what a gate needs to), so on it every such write is refused (`gate_without_receipts`). That is a message, wherever it goes, `messages::send` to the person's own chat included, an edit, an unsend, a reaction, a read receipt (marking read), typing, a pinned message, leaving a group, a group's name, description or disappearing timer, a new chat or group, people added, an admin made, a poll, a call, a location, a forward, a report, a block, a profile and a story. The hub checks for missing lookups locally. It spends the approval before checking the network, reading a file from storage or counting the pace. So a call nobody approved reaches no backend and spends no slot, and an approved call that then shows the wrong chat, person or file is refused with its approval spent: get `shown` or the file's details again and ask the person again. Archiving, muting, pinning a chat and low priority (`messages::chats::arrange`) and marking unread (`messages::chats::mark-unread`) change only what the owner sees: no approval, no pace.

Otherwise the write fails with `NeedsPersonApproval` and nothing is sent. Its `reason` says why, for the person and the operator: nobody allowed it (it was let through by an allow rule, an "always allow" grant or mode `full`, none of which leaves a receipt), the allow was used, the arguments changed, it did not come through the agent harness, no gate with receipts runs, or `not_shown_in_full`. That last one is approval-gate's card: it shows strings up to 256 characters, so a message (or any argument) longer than that is refused: the gate does not show it whole. A file is named by its place in storage and its etag, which fit; `recipients` is kept under that length. A caller treats every reason alike: nothing was sent; ask the person, never retry the same call.

Each such write has a describe function, `<function>::describe`, that approval-gate calls to show the person one line: what the write does, in which chat or as which account, which of the person's accounts sends it, who receives it, on which network, every word it would send, quoted, and every file by name, type and size (`Send the file "plan.pdf" (application/pdf, 1.2 MB), captioned "On my way", in chat beeper:!abc:beeper.com (Ada, WhatsApp, from +15550199 (beeper:whatsapp), seen by Ada (+15550100))`; as an account, `as account beeper:whatsapp (+15550199) on WhatsApp`). It is built from the call's arguments alone and changes nothing. The sending account's number is the person's own, shown to them at the gate: it is no field of any wide event.

**The person's own chats.** Whoever runs the engine names the person's own chats in the hub's environment (`MESSAGES_OWN_CHATS`, chat ids separated by commas), never in a setting any caller could change. A write to one needs the person's approval like any other, `messages::send` included; there, and only while the backend reports nobody else in it, checked at each write, `recipients` may go unsaid. `messages::chats::own-candidates` proposes chats that look like the person's own, to name; `messages::chats::own` lists the named ones and whether each holds only the person now.

**Telling the person something.** `messages::notes::send` takes only `text` and sends it to the person's own chat: the first chat named in `MESSAGES_OWN_CHATS` that its backend reports, at the send, holds nobody but the account. It takes no chat and no recipient, so it cannot be pointed at anyone else, and it reaches nobody but the person: it is marked `onBehalf: "sends_to_person"` and needs no approval, so a worker, a schedule or an agent may call it unattended. Its recipient comes from `theOwnChat`, which `pnpm check:worker` accepts as the person's own address. `theOwnChat` (`messages/own-chat`) asks each named chat in order at that call: one that gained a member since anyone looked, or cannot be read, is passed over, and when none is left the send is refused with `NoOwnChat` and nothing is sent. It keeps a person's pace like any other send. A worker that tells the person something with a title, a link and actions calls `notify::send`, which sends through it.

**A person's pace.** Writes that reach people keep `sendsPerMinute` and `sendsPerHour` per account whoever calls (each account of a network, such as two WhatsApp numbers, keeps its own, as each is its own phone to the network), counted in iii's `state` worker so a restart does not reset them; past either, `TooFast` names the account and says when to try again. The counters are keyed on a digest of the hub's id for the account, never the id: a bridged account's id holds its phone number, and any worker can list the state's keys. The digest keeps the number from being read off a key; it is no secret, so a worker that guesses a number can still check it against one. Sending is attempted once.

## Networks' terms

Some networks allow software to act for a person only through an official API, and some forbid it outright for personal accounts; reaching them through a bridge such as Beeper's, or through a person's signed-in web session, is against their terms and can get an account checkpointed, limited or closed. Telegram allows it with its own rules (consent for each action, no reading in secret). Writing at a person's pace, only what the person asked for, only to people they already talk to, keeps that risk low; it does not remove it.

**Privacy.** Other people's messages are private. The hub keeps them out of traces (`III_DISABLE_TRACE_PAYLOADS=1`, set by the worker itself whatever its environment says) and out of wide events, which carry backends, networks and counts only. A file `messages::attachments::get` fetched sits in storage, readable by whatever can read that bucket, until the sweep deletes it `attachmentHours` later. Message history is kept in the hub's store in plain text, as [Message history](#message-history) says.

**Speech.** Voice notes arrive as attachments: `messages::attachments::get` puts one into storage, to transcribe with `router::transcribe`. To send one, a worker puts what `router::speak` returns (Ogg/Opus) into a bucket `MESSAGES_FILE_BUCKETS` names and passes it as the attachment, with the etag `storage::putObject` answered or `messages::files::get` gives.

## Adding a backend

A backend is a worker named `messages-<backend>` that serves every function `backendContracts("<backend>")` from `messages/backend` makes, internal, with the network's ids. The hub finds it by `messages-<backend>::accounts::list` in the engine's function list; nothing here changes. An operation its network cannot do still answers, with `NotSupported` and whether it needs another route or is not possible. It hands new, edited and deleted messages to `messages::backends::deliver` one at a time, through the engine (`{ dispatch: "remote" }`), with ids only and an `event_id` made from the change alone. The hub takes the backend from the engine's name for the calling worker (`messages-<backend>`) and refuses a call the engine names no worker for, or any other worker, so one backend cannot speak for another; it reads a new or edited message once with the backend's `get` and stores it ([Message history](#message-history)), then raises `messages::on-message` through the engine and fails, never swallows, when the engine did not take it, saying whether it may have landed (`NotRaised`, `landed`). The backend follows the events rule of [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service): what it handed over, and each event's attempts, live in iii's state; an event is recorded once and delivered at least once, raised again until the engine took it or, when it may have landed, until a number of attempts the backend's README names, then reported as `gave_up`. `backend-contract.json` says the same for a backend in another language. A backend's functions answer only the hub: each handler starts with `yield* fromHub("<backend>")` from `messages/hub-only` (a write others see too, below), which refuses a call from any other worker by the engine's name for it (`MESSAGES_HUB_WORKER` in the backend's environment when the hub runs under another name), and agent-guard denies agents every `messages-*` backend function by default.

Every backend chat write requires `account`, the native account id the hub checked against `from` or found for the person's own chat. The backend checks the chat still belongs to that account at dispatch and refuses if it cannot confirm it. This includes each write after a file upload. Upgrade the backends and hub together. An older hub omits this required field and an older backend may ignore it.

A backend's writes others see (every write but `chats::arrange` and `chats::mark-unread`) are marked `onBehalf: "sends"` in `backendContracts`, each with `approvedBy` naming its hub function, the same operation under `messages::` (`messages-<backend>::send` is approved by `messages::send`). The person approves that call at the hub, which spends the approval before it calls the backend, so the backend asks nobody again and needs no describe line or `NeedsPersonApproval` of its own: the person reads the hub's. What keeps it safe is that nobody but the hub reaches it: each handler starts with `yield* fromHub("<backend>")`, and the backend's `iii-permissions.yaml` denies every one of them to agents. `messages::notes::send` calls the backend's `send` too, to the person's own chat that `theOwnChat` checked at that send. `pnpm check:worker` holds all of this (person-approval's README, Approved at the hub).

A backend not written in TypeScript (a phone app serving SMS) implements [`backend-contract.json`](https://github.com/JustYannicc/iii-workers/blob/main/workers/messages/backend-contract.json): every function's JSON Schemas as the engine registers them, the failures and how to return them, and the event call. `pnpm --filter messages contract` writes it from the code, and a test keeps them equal.

## Permissions

Reads (with `attachments::get`, which writes only into its storage bucket, and `files::get`, which reads only an object's metadata), the describe functions, the two refusals the hub answers itself (`accounts::link`, `backups::create`) and `messages::notes::send` are open to agents. `messages::notes::send` reaches only the person, in their own chat checked at the send, and keeps the pace of other sends, so an agent may tell the person something without asking. Keep every other write out of the agent's allowed functions; their guard facts say `write`. What then happens to a write depends on approval-gate:

| approval-gate | A write another person sees, or a `messages::send` to the person's own chat | `chats::arrange`, `chats::mark-unread` |
| --- | --- | --- |
| Its asking modes (`manual`, `auto`), nothing allowing the call | Held for the person; runs once on their allow, which leaves the receipt it spends | Held; runs on the person's allow, needing no receipt |
| An allow rule or an "always allow" grant | Not held, so no receipt: refused with `NeedsPersonApproval`, nothing sent | Goes through |
| Mode `full` | Not held: every one is refused with `NeedsPersonApproval`, nothing sent | Goes through |
| From a worker (the gate holds only agents' calls) | Refused with `NeedsPersonApproval` (`not_through_harness`) | Goes through, in every mode |

A write others see needs no `always_ask` to be safe: wherever it is not held, it is refused. Putting the writes in approval-gate's `always_ask` holds them in mode `full` too, where they would otherwise be refused, so the person can still allow them there. The event and `backends::deliver` are denied to agents. `messages::attachments::sweep`, the hourly sweep's function, and `messages::history::backfill`, the backfill's, are not listed, so an agent's call to run either now needs approval.
