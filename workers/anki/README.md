# anki

A person's Anki flashcards as functions: decks, note types, notes and cards with Anki's own search language, media, what is due and when, the review history and statistics, studying a card, FSRS, import and export, and events when cards come due, a deck is finished or a sync brought changes. The worker keeps its own copy of the collection, opened with [Anki's own library](https://pypi.org/project/anki/), and syncs it with an [Anki sync server](https://docs.ankiweb.net/sync-server.html), the one that ships with Anki, which it can also run. Anki on a phone and a computer sync with the same server, so a card added here reaches them at their next sync while they are off, and their reviews reach the worker.

## Install

```sh
iii call compose::add worker=anki
```

It calls iii's `state` (due checks), `secrets` (the sync account), `storage` (copies of backups), `cron` (a tick every minute) and `configuration` workers.

**What the machine it runs on needs.** This worker runs another language's library: Anki's is Python and Rust, so the worker drives it through a small Python program it ships (`python/`), and the machine must be able to run it:

- a Python 3.12 with the packages of `python/requirements.txt`: `anki` 26.11 and what it needs, each pinned to a version and its SHA-256. With [`uv`](https://docs.astral.sh/uv/), `pnpm --filter anki python` makes it in `python/.venv` (where the worker looks by default), installing with every hash required; installed from the registry (`compose::add`), the bundle has no virtual environment and no scripts, so make one beside it and name it: `uv venv --python 3.12.16 <dir> && uv pip sync --python <dir>/bin/python --require-hashes python/requirements.txt`, then `ANKI_PYTHON=<dir>/bin/python` in the worker's environment. Nothing is fetched when the worker starts. When the Python itself is not on the machine, `uv venv --python 3.12.16` downloads a build of it and checks it against the SHA-256 in uv's own list of builds, refusing one that does not match. `pnpm --filter anki test` makes `python/.venv` first when uv is there, saying so in one line when it has to build it; without it, or with a Python that cannot import Anki's library, the tests that need it are skipped with one line saying why and how to make it (in CI they fail instead);
- a folder for the collection on a local disk (`ANKI_FOLDER`): Anki opens it as a SQLite file;
- with `serve` on, the sync server's port free where it listens: on loopback, at the account's port, unless `ANKI_SERVE_LISTEN` says otherwise. See [Where the sync server listens](#where-the-sync-server-listens).

`anki::export` and `anki::media::get` return base64 in the answer. Large files can exceed a chat's answer limit even when the worker accepts them. For smaller exports, narrow the search or set `with_media` to false.

## Quickstart

The account is one address with the sign-in in it, kept in the secret store:

```sh
# The worker runs with ANKI_SERVE_LISTEN=127.0.0.1:27702: the sync server listens there, and an
# HTTPS front serves it on the private network at the account's address, port 27701.
tailscale serve --bg --https=27701 http://127.0.0.1:27702
# Store the address in the Console's Secrets page, for the reader `anki`, or from a terminal. The
# second line is for secrets 0.2.7 and later. Others on the machine can see both while it runs.
# check-public: allow-next-line a placeholder address and password, not a host
iii call secrets::set --json '{"name":"ANKI_SYNC_ACCOUNT","value":"https://me:PASSWORD@HOST.TAILNET.ts.net:27701/","consumers":["anki"]}' \
  manager_token="$(cat ~/.config/iii/secrets/manager.token)"
iii call configuration::set '{"id":"default-anki","value":{"serve":true}}'
iii call anki::sync
# { "full_sync": "download", "received": true, … }   the first sync takes the server's copy

iii call anki::notes::add '{"deck":"Spanish","note_type":"Basic","fields":{"Front":"comer","Back":"to eat"}}'
iii call anki::decks::study '{"deck":"Spanish"}'
iii call anki::review::next
# { "card": { "question": "comer", "answer": "comer\nto eat", … }, "buttons": [{ "rating": "again", "next": "<1m" }, …] }
```

Then point Anki on the phone and the computer at the same address (Preferences → Syncing → Self-hosted sync server, or AnkiMobile's and AnkiDroid's Advanced settings) and sign in with the same username and password. Read [Moving a collection to the server](#moving-a-collection-to-the-server) before the first sync of a device that already has cards. The server gets the account's password as a hash only (`PASSWORDS_HASHED`), with a salt kept in `server/sync-salt` under the folder; a device stays signed in across restarts, and signs in once more after the account changes. A device signed in before this version signs in once more too.

## Configuration

**From the environment** the worker is started with, because they belong to the machine and no caller of `configuration::set` may change them: another folder, another program to run, another address to send the password to, or another bucket to copy the collection to.

| Variable | Default | What it is |
| --- | --- | --- |
| `ANKI_FOLDER` | none | The folder of the collection (`collection.anki2` and its media), `backups/`, and with `serve` on the sync server's data (`server/`). Unset: every function fails with `NotSetUp` |
| `ANKI_PYTHON` | `python/.venv/bin/python` | A Python with the packages of `python/requirements.txt`: a path, or a JSON list of words. Name the Python itself, not a program that starts it (`uv run …`): the sync server's pid is the one kept, and stopped, when the worker is killed |
| `ANKI_ACCOUNT` | `secret://ANKI_SYNC_ACCOUNT` | The secret holding the sync account: the server's address with the username and password in it, as in the Quickstart (a password with `@`, `:` or `/` percent-encoded). The address and the password are one value, so the password only ever goes to the server it was stored with. Empty: the collection does not sync |
| `ANKI_BACKUP_BUCKET` | `files` | The bucket of iii's storage worker each backup is copied to, under `anki/backups/`. Empty: backups stay in the folder only |
| `ANKI_SERVE_LISTEN` | `127.0.0.1` at the account's port | Where the sync server listens, `HOST:PORT` (`[HOST]:PORT` for IPv6), a port of 1024 or more: where an HTTPS front, such as `tailscale serve`, forwards the account's address. An account on port 443 (or another below 1024) needs it set. An address beyond loopback also needs `ANKI_SERVE_BEYOND_LOOPBACK=1` |
| `ANKI_SERVE_BEYOND_LOOPBACK` | unset | `1`: `ANKI_SERVE_LISTEN` may resolve to an address beyond loopback (every interface, a LAN or tailnet address). The server speaks plain HTTP, and Anki's own username and password are then its only protection against every device that reaches that address. Anything but `1`: such an address keeps the server stopped (`beyond_loopback`) |

The worker reads that secret only inside its sync client and its sync server; no function returns it, and `anki::sync::status` shows the address without the sign-in. When `connect` can hold an account for a protocol it does not carry itself, the account moves there.

**Settings**, entry `default-anki` in the default Compose namespace (`anki` when started directly), changed with `configuration::set` while the worker runs:

| Setting | Default | What it does |
| --- | --- | --- |
| `serve` | `false` | Run Anki's sync server for the account, on loopback by default (`ANKI_SERVE_LISTEN`), behind an HTTPS front that serves the account's address on a private network. Never on a public address: it speaks plain HTTP |
| `syncEveryMinutes` | `10` | How often the worker syncs on its own; `0` only on demand and after writes |
| `syncAfterWrites` | `true` | Sync within a minute after a write |
| `checkEveryMinutes` | `5` | How often what is due is compared, for the events; `0` only after `anki::sync` and after each answer here |
| `maxFileMegabytes` | `20` | The largest media file, import or export handed over in one call, in MiB (1,048,576 bytes); each travels through the engine as one message |

## What it covers

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing.

Everything a person does in Anki, and the function for it. 70 functions, twelve of them previews, and 3 events: 47 rows through Anki's own library, 6 that need Anki on a computer (the function refuses and says so), 1 not possible.

| Through Anki's library (47) | Needs another route (6) | Not possible (1) |
| --- | --- | --- |
| Sync now: `anki::sync` | Add a field or card template: Anki on a computer, since it forces a full sync; `anki::note-types::edit` refuses | Sync with AnkiWeb: its terms allow only Anki's own apps; `anki::sync` refuses an AnkiWeb address |
| Sync state: `anki::sync::status` | Delete a note type: Anki on a computer; `anki::note-types::delete` refuses |  |
| Take the server's copy after a full sync: `anki::sync::full-download` | Change notes' type: Anki on a computer; `anki::notes::change-type` refuses |  |
| Send to an empty server: `anki::sync::full-upload` | Restore a backup: Anki on a computer, which asks before it uploads; `anki::backups::restore` refuses |  |
| Backups: `anki::backups::list` | Import a whole collection (.colpkg): Anki on a computer; `anki::import` refuses it |  |
| Back up now: `anki::backups::create` | Upload over a server that holds a collection: Anki on a computer; `anki::sync::full-upload` refuses |  |
| Deck list with what is due: `anki::decks::list` |  |  |
| New deck: `anki::decks::create` |  |  |
| Custom study (filtered deck): `anki::decks::create-filtered` |  |  |
| Rename or move a deck: `anki::decks::rename` |  |  |
| Delete a deck: `anki::decks::delete` |  |  |
| Deck options: `anki::decks::options::get` |  |  |
| Change deck options: `anki::decks::options::set` |  |  |
| FSRS on: `anki::fsrs::set`; off: `anki::fsrs::switch` |  |  |
| Optimize FSRS: `anki::fsrs::optimize` |  |  |
| Note types: `anki::note-types::list` |  |  |
| A note type's templates and styling: `anki::note-types::get` |  |  |
| New note type: `anki::note-types::create` |  |  |
| Rename, restyle, edit templates, rename fields: `anki::note-types::edit` |  |  |
| Browse notes with a search: `anki::notes::find` |  |  |
| Open notes: `anki::notes::get` |  |  |
| Add a note: `anki::notes::add` |  |  |
| Add many notes: `anki::notes::add-many` |  |  |
| Edit a note: `anki::notes::update` |  |  |
| Delete notes: `anki::notes::delete` (asks) |  |  |
| Find and replace: `anki::notes::find-replace` (asks) |  |  |
| Tags: `anki::tags::list` |  |  |
| Add tags: `anki::tags::add` |  |  |
| Remove tags: `anki::tags::remove` (asks) |  |  |
| Rename a tag: `anki::tags::rename` |  |  |
| Browse cards with a search: `anki::cards::find` |  |  |
| Card info, both sides: `anki::cards::get` |  |  |
| Suspend: `anki::cards::suspend` |  |  |
| Unsuspend: `anki::cards::unsuspend` |  |  |
| Bury: `anki::cards::bury` |  |  |
| Unbury: `anki::cards::unbury` |  |  |
| Change deck: `anki::cards::move` |  |  |
| Flag: `anki::cards::flag` |  |  |
| Set due date: `anki::cards::reschedule` (asks) |  |  |
| Forget: `anki::cards::forget` (asks) |  |  |
| Study the next card: `anki::review::next`; choose the deck: `anki::decks::study` |  |  |
| Answer it: `anki::review::answer` |  |  |
| Undo the answer: `anki::review::undo` |  |  |
| What is due and when: `anki::due` |  |  |
| Review history: `anki::reviews::list` |  |  |
| Statistics: `anki::stats` |  |  |
| Media files: `anki::media::add`, `anki::media::get`, `anki::media::list`, `anki::media::delete`, `anki::media::check`; decks in and out: `anki::import`, `anki::export` |  |  |

**Events**, raised by the worker and observed by others, never called:

| Event | When |
| --- | --- |
| `anki::on-due` | A deck that had nothing due has cards due: a new day, a learning step, new cards |
| `anki::on-deck-finished` | A deck studied today has nothing left due today, wherever it was studied |
| `anki::on-synced` | A sync brought changes from another device, or sent changes |

The worker checks every `checkEveryMinutes`, after each sync and after each answer here. It saves whether each deck has cards due in iii's `state` worker. The first check establishes a baseline. A restart can pick up a change since the previous check. If state is unavailable, checks continue in memory until it returns. Parent decks are raised with their subdecks.

`anki::tick` is the worker's own minute tick (keeps the server running, syncs when due, copies backups, raises the events); `anki::on-config-change` re-reads its settings. Every function's input, output and failures are in its contract (`src/contract/`); what each is for is in [`skills/SKILL.md`](https://github.com/JustYannicc/iii-workers/blob/main/workers/anki/skills/SKILL.md).

## How it keeps a person's history safe

A sync that goes wrong can cost years of reviews, so the worker only makes the syncs that cannot:

- **A normal sync merges both ways** and is the only kind it makes on its own, with one exception: it takes the server's copy (after a backup) when nothing here would be lost, that is when nothing waits to be sent, or when this copy holds no notes, cards, reviews, decks, presets or note types of its own.
- **Otherwise a full sync waits for a person.** The sync fails with `FullSyncRequired`, the worker keeps a file, `full-sync-owed`, in its folder, and refuses every write until a sync or `anki::sync::full-download` clears it, with sync switched on or off; the previews of those that ask are refused too, so nobody is asked about a change that then is. (With sync switched off for good, delete that file to write again.) `anki::sync::full-download::preview` lists what would be lost.
- **A full upload** goes only to a server that holds no collection, and only when `anki::sync::full-upload` is called.
- **Before its first sync**, a collection set up to sync refuses reads and writes with `NotSyncedYet`. Sync status and backups remain available. Collection reads include `last_sync` in UTC (null if never synced) and `sync_configured` so a local-only copy is identifiable.
- **A backup** in Anki's own `.colpkg` format comes before the first write after the worker starts and before every full sync, and is copied to the storage bucket within a minute.
- **A change that forces a full sync** in Anki (adding a field or a card template, deleting a note type, changing notes' type) is undone at once and refused with `WouldForceFullSync`; the previews of the last two are refused already, so nobody is asked about a change that cannot be made. Make those in Anki on a computer.
- **What Anki cannot give back asks the person.** Anki has no bin, and a backup only comes back as the whole collection, in Anki on a computer. So deleting notes, a deck, a note type or media files, replacing text, taking tags off, changing notes' type, moving or resetting cards' due dates, switching FSRS off or fitting its parameters and taking the server's copy are deletions for good (`onBehalf: "deletes_for_good"`): each runs only once the person approved exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and fails with `NeedsPersonApproval` otherwise. Put the twelve in its `always_ask`; [the list](#permissions) is below.
- **Each of them has a `::preview`**, which changes nothing and asks nobody: `anki::notes::delete::preview` says how many notes and cards would go. The change takes back what the preview said, which the person reads, and fails with `NotWhatWasApproved`, changing nothing, when it is another by then. For notes, cards, decks and note types that is `seen`, whose `selection` is a fingerprint of exactly these and of every word in them (not of when a card is due, which changes as the person studies), and for media files `selection`, of what is in each. An id that is not there fails with `NotFound`.
- **What goes is asked of Anki itself**, on a copy of the collection, as import's dry run does (which takes a few seconds, and the collection's size on disk, for a large one): how many notes find-and-replace changes, every tag that goes with the ones named (`lang` takes `lang::es` along), and how many cards go when notes change type, with the fields that have no place in the new one. A preview leaves the collection as it was: the last answer can still be taken back after it. Notes of several types are not moved at once, since Anki would use the first one's fields for all.
- **The line the person reads shows the names of the deck, note type, fields, tags and files, and the text to replace, whole.** A call with more than fits is refused: take off fewer tags, or delete fewer files, at once. A deck with more decks below it than fit is refused too: delete some of those first. Only notes' own text is shortened; and when notes change type, as many of the fields that get another name are named as fit, and the rest counted (the preview lists them all). Reviews of cards that go stay in Anki's history, where they no longer belong to any card.
- **What FSRS remembers of a card** is dropped and worked out again from its entries in the review log here whenever FSRS is switched or its parameters change. A card with only a part of its reviews here gets another memory than it had, one whose entries FSRS cannot work from, such as only a manual reschedule, gets none, and nothing brings the old one back. A card with no entries keeps its own. So `anki::fsrs::set` only switches it on, and only when switching it off again would give every card back what it has now, which it tries on a copy first (a stability within 0.5% and a difficulty within 0.01 are the same, since Anki rounds what it stores at every answer, and that adds up); otherwise it fails with `AsksFirst`, naming `anki::fsrs::switch`. `anki::fsrs::optimize` replaces the parameters, which nothing here keeps, so it asks too. None of them moves a card's schedule.
- **The other bulk writes are dry runs** unless `dry_run` is `false`. `anki::tags::rename` refuses a new name notes already have, which would merge the two tags for good, however the new name is written.
- **An edit made elsewhere is not overwritten**: `anki::notes::update` with `expected_modified` fails with `ChangedSince`.
- **What an edit replaces comes back** as `before`: the old text of the fields and all the old tags from `anki::notes::update`, the old values from `anki::decks::options::set`. Hand them back to undo it. An answer that is lost loses them, so read first when they matter.

## What stays on this machine, and what does not

- **The collection and its media are files here.** Anki's library opens the collection as a SQLite file and reads and writes media as files, so neither can live in an object store. Media outlives this machine through sync: the sync server and every device keep every file.
- **While the worker runs, the collection is its alone.** Anki's lock keeps every other program out. A process loses that lock when it closes the collection's file, as Anki's backup does, so a process of its own makes each backup, from a copy in the worker's folder (which takes a second or two, and the collection's size on disk for that time). Only a full sync lets go of the lock, since Anki closes the collection for it.
- **Backups go to iii's storage worker.** Anki writes them to `backups/` and rotates them (daily, weekly, monthly); each one is copied to `ANKI_BACKUP_BUCKET` under `anki/backups/`. One Anki removed is removed there too, but only one this worker saw in its folder: started on a new machine with an empty folder, it leaves the copies it finds alone.
- **The sync server's data** (with `serve` on) is under `server/`, Anki's own server format. It holds the same collection every device and the worker hold.

## Where the sync server listens

With `serve` on, the worker starts Anki's sync server and checks it every minute (`anki::tick`). Where it listens is decided on the address `ANKI_SERVE_LISTEN` resolves to, not on how it is written: `127.0.0.0/8`, `::1` and `::ffff:127.x.y.z` are loopback; anything else, `0.0.0.0`, `[::]`, `[::ffff:0.0.0.0]` and `[::0.0.0.0]` included, is beyond loopback and needs `ANKI_SERVE_BEYOND_LOOPBACK=1`. The address the server itself reports in its startup line is on the tick's wide event (`anki.server_listening`), with `anki.server_listen` saying `loopback` or `beyond_loopback`.

When it is not running, the tick says why in words and in a code (`anki.server_code`, and `server_code` in the tick's output):

| Code | What happened | What the worker does |
| --- | --- | --- |
| `no_account`, `account_unreadable` | `ANKI_ACCOUNT` names nothing, or a secret that is not an account | Stops the server; nobody signs in with the old account |
| `listen_unreadable` | `ANKI_SERVE_LISTEN` is not `HOST:PORT`, or names an IPv6 zone (`%en0`), which Anki's server does not take | Stays stopped; it never falls back to another address |
| `privileged_port` | A port below 1024, the account's or named | Stays stopped, whatever the system would allow: let the front take 443 and forward to a port of 1024 or more |
| `beyond_loopback` | An address beyond loopback without `ANKI_SERVE_BEYOND_LOOPBACK=1` | Stays stopped |
| `host_unresolved` | The host does not resolve here | Tries again each minute |
| `port_held` | Another process listens at the address and port, or (on macOS, as `lsof` shows it) on every interface at that port; the text names its pid when `lsof` sees it, which without root is only this user's processes | Stays stopped until the port is free |
| `server_exited`, `server_unstartable` | The server stopped by itself, or Python could not start | Starts it again after a minute, then 2, 4, … up to an hour while it keeps stopping within five minutes; the text says when. Turning `serve` off for a round (a minute) and on again, or a server for another account or address starting meanwhile, ends the wait |

A server the worker started keeps its pid in `server/sync-server.pid` under the folder while it runs. A worker killed hard leaves that server running; the next worker on the folder stops it in its first round, whether or not it starts its own (`serve` off, no account or a refused address included), when the pid is still a running `anki.syncserver`. Any other process holding the port is left alone and named.

Not established: whether `tailscale serve` on the tailnet address and the sync server on `127.0.0.1` can share a port number. The Quickstart uses different ones, so the question never arises. Lowered unprivileged-port limits (as in many containers) are not used: ports below 1024 stay refused.

## Moving a collection to the server

A new server holds nothing. Its first collection comes from the device with the latest one:

1. Sync the phone with AnkiWeb, then the computer, so the computer has everything both did.
2. Point the computer at the new server and sync: Anki says the server is empty and offers to upload. Upload. Review history, media and options travel with it.
3. Point the phone at the server and sync: choose download.
4. Call `anki::sync`: the worker takes the server's copy.

## Permissions

Reads (decks, note types, notes, cards, due, history, statistics, media, sync status, backups, export) and the `::preview` functions are allowed for agents without approval; `anki::review::next` changes nothing, and choosing the deck to study is `anki::decks::study`, a write, saved in the collection as clicking a deck in Anki is. Every write needs approval: it changes the collection on every device at the next sync. The twelve Anki cannot give back the worker itself refuses without the person's approval of exactly that call: `anki::notes::delete`, `anki::notes::change-type`, `anki::notes::find-replace`, `anki::tags::remove`, `anki::cards::reschedule`, `anki::cards::forget`, `anki::decks::delete`, `anki::note-types::delete`, `anki::media::delete`, `anki::fsrs::switch`, `anki::fsrs::optimize` and `anki::sync::full-download`. Keep them in approval-gate's `always_ask`. `anki::tick` and `anki::on-config-change` are the worker's own and denied to agents. The events are private: only the worker raises them, and a chat may observe them.

## Observability

Each invocation is one wide event with the operation and the counts it learned (ids, totals, dry run, whether it wrote), never a card's text, a search or the account. The tick's carries the sync server's state as fields: `anki.server`, `anki.server_code`, `anki.server_listen`, `anki.server_listening` and `anki.server_leftover_stopped` (the pid of a server a previous run left behind, stopped in that round). The worker keeps every function's input and output out of the engine's traces. Anki's own diagnostics go to the worker's output.
