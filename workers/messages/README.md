# messages

One door to a person's own chats on every network: accounts, chats, messages, people, attachments, read state, sending, reacting, editing and deleting, and every new message as an iii event. Each network sits behind it as a backend, a worker named `messages-<backend>`, the way providers sit behind iii's `llm-router` and `judge`: a caller uses `messages::*` and never learns which backend answered. It acts as the person, on their own accounts, not as a bot.

**Which networks agents may read is a switch per network** ([Networks agents may read](#networks-agents-may-read)). By default an agent sees what the person sees on WhatsApp, X and Signal, every chat, message, person and file, and nothing on Telegram or any other network. Writes are not open: everything another person would see runs only on the person's approval of exactly that call ([Writes show what they do](#writes-show-what-they-do)). Leave the hub out of an agent's reach (agent-guard, approval-gate's `never`) where it should not read the person's chats.

[`messages-bridges`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages-bridges) connects WhatsApp, Signal, Telegram and X accounts through local mautrix bridges. Follow its installation and sign-in instructions for each network.

**Beside iii's own `whatsapp`, `slack` and `telegram-bot`.** iii's `whatsapp` worker, in its linked-phone mode, is the person's own WhatsApp account, paired as a linked device; its Cloud API mode is a business number, not the person. `slack` acts as a bot, or as a person with a user token. `telegram-bot` is a bot that talks to an agent, never the person's own Telegram. Each has functions of its own and none answers for every network, so `messages` is the layer, and these sit beside it. iii's `whatsapp` is not a backend of this layer: a `messages-whatsapp` worker serving the backend contract by calling it needs it to hand over what a received photo needs to be downloaded and which message a reaction is on, and it hands over neither.

## Install

```sh
iii call compose::add worker=messages worker=messages-bridges worker=connect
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
# { "accounts": [ { "id": "bridges:whatsapp:15550199", "network": "WhatsApp", "status": "connected", … } ], "unanswered": [] }

iii call messages::chats::list unread_only=true limit=5
# { "chats": [ { "id": "bridges:!abc:example.org", "title": "Ada", "network": "WhatsApp", "unread_count": 2, … } ], "has_more": true, "older": "…", "unanswered": [] }

iii call messages::chats::get chat='bridges:!abc:example.org'
# { "chat": { … }, "shown": { "to": "Ada", "network": "WhatsApp", "from": "+15550199 (bridges:whatsapp:15550199)", "recipients": "Ada (+15550100)" } }

iii call messages::send chat='bridges:!abc:example.org' to=Ada network=WhatsApp from='+15550199 (bridges:whatsapp:15550199)' recipients='Ada (+15550100)' text='On my way'
# NeedsPersonApproval, reason "not_through_harness": a write others see runs only on the person's
# approval of an agent's call, which a call from the command line never carries

iii call messages::notes::send text='The parcel came'
# { "chat": "bridges:!self:example.org", "message": "…" }: to the person's own chat, no approval
```

## Configuration

The hub's environment, set by whoever runs the engine where the hub starts. Any caller of `configuration::set` can change a setting, and each of these decides where a write may leave out who receives it, which stored files may go to someone else, or where other people's files land, so none is a setting:

| Variable | Unset | What it does |
| --- | --- | --- |
| `MESSAGES_OWN_CHATS` | no chat | The chats named as the person's own, chat ids separated by commas ([below](#writes-show-what-they-do)). An agent may write to one without anybody's yes, so name one only behind a backend that lets no text act as anything but a message: `messages-bridges` from the version that [refuses its bridges' orders](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages-bridges#how-it-works-the-model-on-matrix) |
| `MESSAGES_FILE_BUCKETS` | no bucket: every write with a file is refused, naming the variable | The buckets in iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage) worker a write may send a file from, separated by commas. A file elsewhere is refused, so an agent cannot send whatever storage holds |
| `MESSAGES_ATTACHMENTS_BUCKET` | no bucket: `messages::attachments::get` is refused, naming the variable | The bucket `messages::attachments::get` puts received files into. It must exist in `storage`. Name it in `MESSAGES_FILE_BUCKETS` too for a received file to be sent on |
| `MESSAGES_DATABASE` | unset: history off | The `database` worker's connection the message history is kept in. Unset, empty or only spaces, the history is off and the hub never calls the `database` worker. Set, the hub starts without the database and uses it once it answers; a name the worker has no connection for leaves the history unavailable, never another connection |

A typical hub runs with `MESSAGES_ATTACHMENTS_BUCKET=messages` and `MESSAGES_FILE_BUCKETS=messages`.

Entry `default-messages` in the default Compose namespace (`messages` when started directly) for the rest. Change it with `configuration::set`; the next call uses the new value.

| Setting | Default | What it does |
| --- | --- | --- |
| `agentsMayRead` | WhatsApp, X and Signal on; Telegram and every other network off | Which networks agents may read ([below](#networks-agents-may-read)) |
| `attachmentHours` | `24` | How long a file `messages::attachments::get` put into storage stays there; the hourly sweep deletes it after that |
| `backfillDays` | `90` | How far back the backfill pages a chat's history into the store; a reader paging `messages::list` further back still reads older pages through the backend. Nothing stored is deleted for being older, and raising it does not reach further back in chats the backfill already read that far |
| `backfillPages` | `10` | How many backend pages (of an account's chats or a chat's history) one backfill run asks for, every 10 minutes; `0` turns the backfill off |
| `historyPage` | `50` | How many messages one page of `messages::list` holds |
| `historyRetrySeconds` | `5` | The first wait before trying again to create the history's tables when the database did not answer; it doubles each try |
| `historyRetryMostSeconds` | `300` | The longest of those waits |
| `historyGaps` | `1000` | How many chats may wait for their history to be read again after messages arrived while it was unavailable; past it, a delivery in another chat is not raised and its backend hands it over again |
| `historyGapDeletions` | `100` | How many deleted messages of one chat the hub remembers (ids only) while the history is unavailable; past it, a deletion in that chat is not raised and its backend hands it over again |
| `backendSeconds` | `30` | How long the hub waits for a backend. A read then fails with `BackendUnavailable`, a write with `OutcomeUnknown`, since it [may have happened](#writes-show-what-they-do) |
| `mostFileMegabytes` | `10` | The largest file, in MiB, the hub moves between storage and a backend either way; storage takes at most 10 MiB through the engine |
| `sendsPerMinute` | `6` | The most writes to people per account in a minute, whoever calls |
| `sendsPerHour` | `60` | The same, per hour |

## Networks agents may read

The setting `agentsMayRead` holds one switch per network. A network whose switch is off is **closed**: the hub gives its chats, messages, people and files only to a console page, and refuses everyone else, other workers and the command line (`iii call`) included, because an agent can come through them and the engine names only the last caller. A console page whose call carries an agent's session is refused too. The console is known by the name it connects under (`browser:…`), which nothing reserves: a worker that sets out to pose as a page passes.

A network that is on is read by everyone, as if there were no switch, with three differences while any other switch is off, connected or not. A file of a chat is handed out only once the hub knows its network, so after a restart with the history off its message has to be read again first. A file put into storage before the hub kept a folder per network is refused until it is fetched again. And a listing asks the backend for its accounts first, so it needs that answer too.

| Switch | Default | Decides for |
| --- | --- | --- |
| `agentsMayRead.whatsapp` | on | WhatsApp |
| `agentsMayRead.x` | on | X (Twitter) |
| `agentsMayRead.signal` | on | Signal |
| `agentsMayRead.telegram` | off | Telegram |
| `agentsMayRead.otherNetworks` | off | Every network without a switch of its own |

It is a setting, so it changes while the hub runs, from the next call on. Whoever may call `configuration::set` can change it: keep that from agents, as agent-guard does by default. Until the hub has read its stored settings once after a start, every network is closed.

What each function does for a closed network, when the caller is not the console:

| Function | For a closed network |
| --- | --- |
| `messages::chats::get`, `messages::list`, `messages::get`, `messages::people::search`, and `messages::chats::list` or `messages::search` naming an account or chat | Fails with `Refused` (`status: 403`), naming the network and this setting |
| `messages::chats::list`, `messages::search`, `messages::chats::own`, `messages::chats::own-candidates` | Leaves it out and names it in `networks_left_out` |
| `messages::attachments::get` | Refused the same way. An attachment's id does not say which chat it is in: the hub knows from the read that handed it out, or from the history |
| `messages::files::get` | Refused for a file `messages::attachments::get` put into storage from a closed network |
| `messages::chats::arrange`, `messages::chats::mark-unread` | Refused the same way: they need no approval, so a caller could try titles until one is right |
| A write that sends a file received on it (`messages::send`, `messages::stories::post`, `messages::profile::update`), or `messages::forward` out of one of its chats | Refused, though the person approved it |
| Every other write | Goes on as before, on the person's approval. When what it shows is not what the network has, `NotWhatWasShown` names the field and does not say what the network has instead. When its backend does not make an edit or a deletion, `NotSupported` does not say why, since that can tell what the message is |
| `messages::accounts::list`, `messages::backends::list` | As before: which accounts exist, each with the person's own name, number or handle on it |
| `messages::on-message` | As before: ids, times and whether the person sent it |

**When the hub cannot tell** which network something is on, because its backend does not answer or does not list the account, it treats it as closed and says that it could not check: a read fails with `Refused`, a listing names the backend under `unanswered`. This is so for an attachment too, when the hub has not read its message since it started and the history does not hold it: read the message with `messages::get`, then ask for the file again.

**Paging.** What is left out is left out before a page is cut, so no page is short, repeated or ended early by it. A backend with both open and closed networks is asked for each open account alone, so `limit` counts per account there. A `messages::chats::list` or `messages::search` cursor that pages everything a backend has is refused with `BadId` once one of its networks is closed: start again without it. With the history off, a search looks on for up to ten more backend pages to fill its own; past that, a page can be short and say there is more.

The history goes on storing a closed network's messages, and `messages::on-message` goes on being raised for them, with ids only. The switch is held here, in the hub. It does not reach what an agent read before the network was switched off, or a worker that reads the `database` or `storage` worker directly.

## Functions

Use `messages::backends::list` to see which networks are connected. Each backend implements the same contract. For an unsupported operation, `NotSupported` says whether another route is needed (`another_route`) or the network cannot do it (`not_possible`). See [what the bridges support](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages-bridges#how-it-works-the-model-on-matrix) for network limits.

| Function | For |
| --- | --- |
| `messages::backends::list` | The backends running, with the networks each reaches, and whether the message history is available (`history`) |
| `messages::accounts::list` | Every account on every network, with whether it works |
| `messages::chats::list`, `messages::chats::get` | Chats, newest activity first, and one chat |
| `messages::list`, `messages::search`, `messages::get` | History, search, one message |
| `messages::send`, `messages::edit`, `messages::delete`, `messages::react` | Write in a chat |
| `messages::chats::mark-read` | Marking a chat read, which the others may see |
| `messages::chats::arrange`, `messages::chats::mark-unread` | Archiving, muting, pinning a chat, low priority; marking unread: only the owner sees them |
| `messages::chats::start`, `messages::chats::create`, `messages::chats::update`, `messages::chats::members`, `messages::chats::admins`, `messages::chats::leave`, `messages::people::block`, `messages::typing`, `messages::pin`, `messages::polls::create`, `messages::profile::update`, `messages::calls::start`, `messages::locations::share`, `messages::forward`, `messages::report`, `messages::stories::post` | Not yet: no backend carries them, so each refuses with `NeedsAnotherRoute` before anybody is asked ([below](#writes-no-backend-carries-yet)) |
| `messages::accounts::link`, `messages::backups::create` | The hub refuses linking and backups and names the route to use |
| `messages::attachments::get`, `messages::files::get`, `messages::people::search` | A file put into storage; what storage has for a file a write sends; people to write to |
| `messages::chats::own`, `messages::chats::own-candidates` | The chats the person named as their own; chats that look like theirs, to name |
| `messages::notes::send` | Tells the person something: a plain text to their own chat; reaches nobody else, so no approval |
| `messages::on-message` | Event: a message arrived, was edited or deleted, ids only, delivered at least once (deduplicate on `event_id`). Private: only messages calls it, others observe it |
| `messages::backends::deliver` | How a backend hands over one event; the hub raises it through the engine. Internal |

**Files.** A file goes through iii's `storage` worker, never through a call: `messages::attachments::get` puts what someone sent into the bucket `MESSAGES_ATTACHMENTS_BUCKET` names (under `attachments/` and its network's folder, keyed by the attachment, so fetching it again replaces it) and answers with `file: { bucket, key, etag }`, its name, type and size as storage has them. A write that sends a file (`send`'s `attachment`, `stories::post`, `profile::update`'s `photo`) names it by that `file`, etag included, with `file_name`, `mime_type` and `size_bytes` beside it; for a file another worker put there, `messages::files::get` gives the `file`, `mime_type` and `size_bytes` to pass, refusing a file no write may send (a bucket not named, or larger than `mostFileMegabytes`). The etag pins the file: it is among the arguments the person approves, so an approval is of one object, not of whatever later sits under its key. At the send the hub reads the object's metadata (`storage::headObject`) and refuses with `NotWhatWasShown`, naming the field, when its etag, type or size is not what the call carries; then it reads the bytes and refuses the same way when storage gives them under another etag (the object was replaced in between) or at another size. It reads only from a bucket `MESSAGES_FILE_BUCKETS` names and only up to `mostFileMegabytes`, then hands the bytes to the backend; nothing is sent on a refusal. The approval card shows the call's name, type and size, which are what storage has once the checks pass. Agents cannot write to storage (agent-guard denies `storage::*`), so an agent sends a file some worker put there: one `messages::attachments::get` or `media::download` gave.

**The sweep.** Every hour, on iii's `cron`, the hub deletes the objects under `attachments/` in the `MESSAGES_ATTACHMENTS_BUCKET` bucket last written more than `attachmentHours` ago, and nothing else in any bucket; `messages::attachments::sweep` with `{}` runs it now. A file fetched again is written again, and its time starts over. It lists a page at a time and deletes that page's files before the next; a page it cannot list fails the run, which the next hour runs again, and a single file it cannot delete is counted on the run's wide event while the rest go on. Copy a file elsewhere to keep it.

**Ids.** Accounts, chats and attachments carry their backend: `bridges:whatsapp:15550199`, `bridges:!abc:example.org`. Messages are named with their chat and people with their account, so theirs are the network's own. A call that names no account asks every backend at once; one that cannot answer is listed under `unanswered` with why, and with the cursor that asks it again where it was. `has_more` speaks only for those that answered.

**Paging.** `older` pages back until no backend that answered has anything more; a chat's history also gives `newer`, and its `has_more` is about the direction paged. A cursor of `messages::chats::list` holds each asked backend's own cursor; one that holds no page of the backend a call names is refused with `BadId`, and so is one with a name in it that is no backend's and no account's. There `limit` counts per backend asked, and order by time holds within a page. With the history on, `messages::list` and `messages::search` page the store instead: their cursors name a place in it (a time and a message), `limit` counts in all, and the order by time holds across pages.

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
- **What is read.** A chat the store has never read goes through its backend once, at the first `messages::list`, or `messages::search` naming that chat, and what came back is kept. Paging `messages::list` back past what the store holds reads the backend's next pages (three at most a call) from the cursor the store keeps, and keeps them. `messages::get` asks the backend for a message the store lacks or holds as pending and for one of the person's own, whose edits are not all handed over, and keeps the answer; when the backend cannot answer, the stored copy stands.
- **The backfill.** Every 10 minutes on iii's `cron` (`messages::history::backfill` with `{}` runs it now) the hub records the accounts every running backend reports, pages the chat list of each account it has not listed to the end, then pages back one page of each chat whose history it has not read to the end, newest activity first, until `backfillPages` backend pages are spent. Each next run resumes from the cursors in the store. A chat stops at `backfillDays`; `messages::chats::list` and `messages::accounts::list` record what they see too.

What the store holds: the accounts and chats seen (ids as `<backend>:<network id>`, network, latest activity, how far each history was read and the backend's cursor to read on), and each message (its chat and id, account, sender's id and name, text, kind, when it was sent, edited and deleted, reactions, the attachments' ids and metadata, and the whole message as the backend gave it). Search runs on a `tsvector` of the text (PostgreSQL's `simple` configuration, accents taken off first) under a GIN index: every word given must be in the message, matched by whole word, case and accents aside; `from`, `after`, `before`, `media` and one account or chat filter beside it. `media: "link"` means text with an `http` address in it.

What that means for a caller: **search finds only what the store has**, the messages that arrived while the hub ran and the history the backfill or a reader paged in, not the network's whole history. A message changes in the store only when its backend hands over its edit or deletion, or when `messages::get` reads one of the person's own, which it always asks the backend for, and `unanswered` is empty for `messages::search` but for a backend that did not say [which network an account is on](#networks-agents-may-read).

**This is other people's messages, kept in plain text.** The store holds other people's message text, names, handles and phone numbers as their messages carry them, unencrypted, in the PostgreSQL database the deployment names, on the machine that runs it and in its backups wherever they reach. Give the connection's role that database alone. When PostgreSQL refuses a write, its error can quote the row, text included: the hub's failures name only the kind of refusal, but the `database` worker logs the error it got. The `database` worker can read all of it, and so can any worker that can call `database::query` on the `messages` connection, beside this layer; reads through this layer are open to agents for the [networks agents may read](#networks-agents-may-read). Nothing is ever removed from the store but the content of a deleted message: to forget it all, stop the hub and drop its tables (`accounts`, `chats`, `messages`, `messages_migrations`).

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

Every write names, besides the chat's or account's id, who it is about, the `network`, and `from`, which of the person's accounts sends it: the account's own number or handle as its backend gives it in `messages::accounts::list` (its `self`), with the account's id in brackets beside it (`+15550199 (bridges:whatsapp:15550199)`), else the id alone. It is always named, so the line keeps its shape when a second account of the network arrives. The hub checks `from` on the id, which must be exactly the sending account's, the chat's own account for a write in a chat: two accounts that show the same name (two numbers of one person's, or two accounts with no number or handle, named only by the person's name) differ there. A name beside the id must be the one the backend gives that account; reading it is the only reason a write in a chat asks the backend for its accounts, so a `from` of the id alone goes on while the accounts list does not answer, and `messages::chats::get` then gives the id alone. A write as an account reads the accounts list anyway, since it must find that account there. `from` is not who sent a message: `messages::search`'s `from` filters by that, and `messages::forward`'s `from_chat` is the chat the message is forwarded from. A write in a chat names `to` (the chat's title) and `recipients`, who receives it: for a direct chat the other person's name and handle or number as the network shows it (`Ada (+15550100)`), for a group how many are in it besides the account and up to the first ten by name and handle (`a group of 12 besides the account: Ada (@ada), Grace (+1…), and 10 more`). Names collide across networks and within one; the handle or number is what tells them apart. `messages::chats::get` gives `to`, `network`, `from` and `recipients` as `shown`, to pass on as they are. A write as an account names a `name` beside every person's id. That is what the person approving it reads, with the text and every file's name, type and size, and once the person has approved, the hub checks each against the chat, the account, storage and the network's own directory before anything is sent: a mismatch, or an id that no longer resolves to the name shown, is refused with `NotWhatWasShown`, naming the field, with ids only in its message. `recipients` may go unsaid only in a chat named as the person's own that holds nobody else (below); anywhere else leaving it out is refused the same way. Each write tells the rules guard it writes.

**An edit and a deletion say which message.** An id tells the person nothing, so `messages::edit` and `messages::delete` also name `sent_at`, exactly as `messages::get`, `messages::list` or `messages::on-message` gives it, and `message_text`, how the message reads now, as `messages::get` gives it: all of it, or of a longer one the first 30 to 200 characters, which the line then says it begins with. After the approval the hub reads the message from its backend and refuses with `NotWhatWasShown` when the account did not send it, it is deleted, it was sent at another time or it begins otherwise. A network may let a group's admin delete what somebody else wrote; this does not. A deletion takes what goes with the message too, so `messages::delete` names that in `message_kind` (`image`, `file`, `voice`…), the message's kind as `messages::get` gives it, left out for text alone; the line says `with a picture`, and the hub refuses a call that leaves it out. `message_text`, and `message_kind` with it, may go unsaid only where the network is closed to the caller, who cannot know them: the line then says that they are not given.

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing. `messages::notes::send` and `messages::backends::deliver` leave such a field out: other workers call them, installed apart from the hub, and the note or the message has to arrive.

**Everything others see runs on the person's approval of exactly that call.** Sending someone something is treated like spending, through [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval): the write acts only on a receipt approval-gate keeps when the person allows exactly that call, with exactly those arguments, and spends it once. Stock approval-gate keeps no receipts (person-approval's README says what a gate needs to), so on it every such write is refused (`gate_without_receipts`). That is a message, wherever it goes, `messages::send` to the person's own chat included, an edit, an unsend, a reaction, and a read receipt (marking read); the [others](#writes-no-backend-carries-yet) will ask the same way once a backend carries them. The hub checks for missing lookups locally. It spends the approval before checking the network, reading a file from storage or counting the pace. So a call nobody approved reaches no backend and spends no slot, and an approved call that then shows the wrong chat, person or file is refused with its approval spent: get `shown` or the file's details again and ask the person again. Archiving, muting, pinning a chat and low priority (`messages::chats::arrange`) and marking unread (`messages::chats::mark-unread`) change only what the owner sees: no approval, no pace.

Otherwise the write fails with `NeedsPersonApproval` and nothing is sent. Its `reason` says why, for the person and the operator: nobody allowed it (it was let through by an allow rule, an "always allow" grant or mode `full`, none of which leaves a receipt), the allow was used, the arguments changed, it came neither through the agent harness nor from approval-gate, no gate with receipts runs, or `not_shown_in_full`. That last one is approval-gate's card: it shows strings up to 256 characters, so a message (or any argument) longer than that is refused: the gate does not show it whole. A file is named by its place in storage and its etag, which fit; `recipients` is kept under that length. A caller treats every reason alike: nothing was sent; ask the person, never retry the same call.

Each such write has a describe function, `<function>::describe`, that approval-gate calls to show the person one line: what the write does, in which chat or as which account, which of the person's accounts sends it, who receives it, on which network, the words it would send, quoted, a long text cut where it can be seen, and every file by name, type and size (`Send the file "plan.pdf" ("application/pdf", 1.2 MB) with the caption "On my way" in "Ada" on WhatsApp, seen by "Ada (+15550100)", chat "bridges:!abc:example.org". As "+15550199 (bridges:whatsapp:15550199)"`). It is built from the call's arguments alone and changes nothing. The sending account's number is the person's own, shown to them at the gate: it is no field of any wide event.

**The person's own chats.** Whoever runs the engine names the person's own chats in the hub's environment (`MESSAGES_OWN_CHATS`, chat ids separated by commas), never in a setting any caller could change. A write to one needs the person's approval like any other, `messages::send` included; there, and only while the backend reports nobody else in it, checked at each write, `recipients` may go unsaid. `messages::chats::own-candidates` proposes chats that look like the person's own, to name; `messages::chats::own` lists the named ones and whether each holds only the person now.

**Telling the person something.** `messages::notes::send` takes only `text` and sends it to the person's own chat: the first chat named in `MESSAGES_OWN_CHATS` that its backend reports, at the send, holds nobody but the account. It takes no chat and no recipient, so it cannot be pointed at anyone else, and it reaches nobody but the person: it is marked `onBehalf: "sends_to_person"` and needs no approval, so a worker, a schedule or an agent may call it unattended. Its recipient comes from `theOwnChat`, which `pnpm check:worker` accepts as the person's own address. `theOwnChat` (`messages/own-chat`) asks each named chat in order at that call: one that gained a member since anyone looked, or cannot be read, is passed over, and when none is left the send is refused with `NoOwnChat` and nothing is sent. It keeps a person's pace like any other send. A worker that tells the person something with a title, a link and actions calls `notify::send`, which sends through it.

**What the line says.** The lines of the five writes the backends carry (`src/lines.ts`) are made with `asked` (`person-approval/line`), which holds each call to the 256 characters the card shows: `Change the message "See you at 8", sent 2026-12-27 14:02:33.512 UTC, to say "See you at 9" in "Family and friends" on WhatsApp, seen by a group of at least 12 others: "Ada (+15550100), Bob (+15550101),…", chat #2b09de0551af. As "bridges:whatsapp:15550199"`. What happens, when a message that is changed was sent, the person of a direct chat, how many a group has at least (a bridge does not always know every member, and of a channel or a status it names nobody), the file's name, the chat and the account always stand. A larger group's line names the first members and says that there are more, and `recipients` holds no more names either: somebody who joins or leaves changes the count, which the hub checks, but one member swapped for another beyond those names goes unnoticed. In a direct chat the person's number or handle is never cut (one too long for `recipients` ends in a reference). Only a text, a chat's title, a person's long name, a file's type and the names in a group are shortened, where it can be seen, and the card shows them beside the line. Where room is short an id is said by its reference. A call whose line has no room even so is refused before anybody is asked, and so are a deletion of the person's own copy alone and a message without text or file.

**A person's pace.** Writes that reach people keep `sendsPerMinute` and `sendsPerHour` per account whoever calls (each account of a network, such as two WhatsApp numbers, keeps its own, as each is its own phone to the network), counted in iii's `state` worker so a restart does not reset them; past either, `TooFast` names the account and says when to try again. The counters are keyed on a digest of the hub's id for the account, never the id: a bridged account's id holds its phone number, and any worker can list the state's keys. The digest keeps the number from being read off a key; it is no secret, so a worker that guesses a number can still check it against one.

**A write that may have happened.** Each write is attempted once. When it reached the backend or the network and no answer came that can be read (none in time, a crash, a lost connection, an answer in another shape), it fails with `OutcomeUnknown`, never as refused or unavailable: a message said to have failed is sent again, and arrives twice. A slow backend can even finish it after the hub stopped waiting. So wait a minute and look in the chat before making the call again, or ask the person to look when the network is closed to you. Its approval is spent, so another try asks the person again. The hub's other failures of a write mean that no message went out.

### Writes no backend carries yet

Sixteen writes have no backend that does them: a person who said yes to one would only see it fail. So their contracts say `refuses`, and the hub answers `NeedsAnotherRoute` before it asks anybody or anything; the person does it in the network's own app, which the refusal names, where that has it. Their code is kept in `src/writes-ahead.ts` and tested behind the approval, on the contract as built. When a backend carries one, its line moves to `src/writes.ts` with `requirePersonApproval` first, `notCarried` becomes `sends` in its contract, and its approval line is made with `asked`.

## Networks' terms

Some networks allow software to act for a person only through an official API, and some forbid it outright for personal accounts; reaching them through a bridge or through a person's signed-in web session is against their terms and can get an account checkpointed, limited or closed. Telegram allows it with its own rules (consent for each action, no reading in secret). Writing at a person's pace, only what the person asked for, only to people they already talk to, keeps that risk low; it does not remove it.

**Privacy.** Other people's messages are private. The hub keeps them out of traces (`III_DISABLE_TRACE_PAYLOADS=1`, set by the worker itself whatever its environment says) and out of wide events, which carry backends, networks and counts only. A file `messages::attachments::get` fetched sits in storage, readable by whatever can read that bucket, until the sweep deletes it `attachmentHours` later. Message history is kept in the hub's store in plain text, as [Message history](#message-history) says.

**Speech.** Voice notes arrive as attachments: `messages::attachments::get` puts one into storage, to transcribe with `router::transcribe`. To send one, a worker puts what `router::speak` returns (Ogg/Opus) into a bucket `MESSAGES_FILE_BUCKETS` names and passes it as the attachment, with the etag `storage::putObject` answered or `messages::files::get` gives.

## Adding a backend

A backend is a worker named `messages-<backend>` that serves every function `backendContracts("<backend>")` from `messages/backend` makes, internal, with the network's ids. The hub finds it by `messages-<backend>::accounts::list` in the engine's function list; nothing here changes. An operation its network cannot do still answers, with `NotSupported` and whether it needs another route or is not possible. A write the network may have taken, though its answer does not say so, fails with `OutcomeUnknown`, never `Refused` or `BackendUnavailable`. It hands new, edited and deleted messages to `messages::backends::deliver` one at a time, through the engine (`{ dispatch: "remote" }`), with ids only and an `event_id` made from the change alone. The hub takes the backend from the engine's name for the calling worker (`messages-<backend>`) and refuses a call the engine names no worker for, or any other worker, so one backend cannot speak for another; it reads a new or edited message once with the backend's `get`, which gives a message whole, as `list` does (as it reads now, with its reactions), and stores it ([Message history](#message-history)), then raises `messages::on-message` through the engine and fails, never swallows, when the engine did not take it, saying whether it may have landed (`NotRaised`, `landed`). The backend follows the events rule of [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service): what it handed over, and each event's attempts, live in iii's state; an event is recorded once and delivered at least once, raised again until the engine took it or, when it may have landed, until a number of attempts the backend's README names, then reported as `gave_up`. `backend-contract.json` says the same for a backend in another language. A backend's functions answer only the hub: each handler starts with `yield* fromHub("<backend>")` from `messages/hub-only` (a write others see too, below), which refuses a call from any other worker by the engine's name for it (`MESSAGES_HUB_WORKER` in the backend's environment when the hub runs under another name), and agent-guard denies agents every `messages-*` backend function by default.

Every backend chat write requires `account`, the native account id the hub checked against `from` or found for the person's own chat. The backend checks the chat still belongs to that account at dispatch and refuses if it cannot confirm it. This includes each write after a file upload. Upgrade the backends and hub together. An older hub omits this required field and an older backend may ignore it. A backend's write refuses a call with a field it does not take, by the field's name, so nothing is sent that does less than the person approved.

A backend's writes others see (every write but `chats::arrange` and `chats::mark-unread`) are marked `onBehalf: "sends"` in `backendContracts`, each with `approvedBy` naming its hub function, the same operation under `messages::` (`messages-<backend>::send` is approved by `messages::send`). The person approves that call at the hub, which spends the approval before it calls the backend, so the backend asks nobody again and needs no describe line or `NeedsPersonApproval` of its own: the person reads the hub's. What keeps it safe is that nobody but the hub reaches it: each handler starts with `yield* fromHub("<backend>")`, and the backend's `iii-permissions.yaml` denies every one of them to agents. `messages::notes::send` calls the backend's `send` too, to the person's own chat that `theOwnChat` checked at that send. `pnpm check:worker` holds all of this (person-approval's README, Approved at the hub).

A backend not written in TypeScript (a phone app serving SMS) implements [`backend-contract.json`](https://github.com/JustYannicc/iii-workers/blob/main/workers/messages/backend-contract.json): every function's JSON Schemas as the engine registers them, the failures and how to return them, and the event call. `pnpm --filter messages contract` writes it from the code, and a test keeps them equal.

## Permissions

Reads (with `attachments::get`, which writes only into its storage bucket, and `files::get`, which reads only an object's metadata), the describe functions, the two refusals the hub answers itself (`accounts::link`, `backups::create`) and `messages::notes::send` are open to agents. The hub itself refuses a read of a network [agents may not read](#networks-agents-may-read), whatever the permissions allow. `messages::notes::send` reaches only the person, in their own chat checked at the send, and keeps the pace of other sends, so an agent may tell the person something without asking. Keep every other write out of the agent's allowed functions; their guard facts say `write`. What then happens to a write depends on approval-gate:

| approval-gate | A write another person sees, or a `messages::send` to the person's own chat | `chats::arrange`, `chats::mark-unread` |
| --- | --- | --- |
| Its asking modes (`manual`, `auto`), nothing allowing the call | Held for the person; runs once on their allow, which leaves the receipt it spends | Held; runs on the person's allow, needing no receipt |
| An allow rule or an "always allow" grant | Not held, so no receipt: refused with `NeedsPersonApproval`, nothing sent | Goes through |
| Mode `full` | Not held: every one is refused with `NeedsPersonApproval`, nothing sent | Goes through |
| From a worker (the gate holds only agents' calls) | Refused with `NeedsPersonApproval` (`not_through_harness`) | Goes through, in every mode |

A write others see needs no `always_ask` to be safe: wherever it is not held, it is refused. Putting the writes in approval-gate's `always_ask` holds them in mode `full` too, where they would otherwise be refused, so the person can still allow them there. `backends::deliver` is denied to agents. The event is private: only the worker raises it, and a chat may observe it. `messages::attachments::sweep`, the hourly sweep's function, and `messages::history::backfill`, the backfill's, are not listed, so an agent's call to run either now needs approval.
