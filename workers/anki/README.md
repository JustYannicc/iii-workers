# anki

A person's Anki flashcards as functions: decks, note types, notes and cards with Anki's own search language, media, what is due and when, the review history and statistics, studying a card, FSRS, import and export, and events when cards come due, a deck is finished or a sync brought changes. The worker keeps its own copy of the collection, opened with [Anki's own library](https://pypi.org/project/anki/), and syncs it with an [Anki sync server](https://docs.ankiweb.net/sync-server.html), the one that ships with Anki, which it can also run. Anki on a phone and a computer sync with the same server, so a card added here reaches them at their next sync while they are off, and their reviews reach the worker.

## Install

```sh
iii call compose::add worker=anki
```

It calls iii's `secrets` (the sync account), `storage` (copies of backups), `cron` (a tick every minute) and `configuration` workers.

**What the machine it runs on needs.** This worker runs another language's library: Anki's is Python and Rust, so the worker drives it through a small Python program it ships (`python/`), and the machine must be able to run it:

- a Python 3.12 with the packages of `python/requirements.txt`: `anki` 26.11 and what it needs, each pinned to a version and its SHA-256. With [`uv`](https://docs.astral.sh/uv/), `pnpm --filter anki python` makes it in `python/.venv` (where the worker looks by default), installing with every hash required; installed from the registry (`compose::add`), the bundle has no virtual environment and no scripts, so make one beside it and name it: `uv venv --python 3.12.16 <dir> && uv pip sync --python <dir>/bin/python --require-hashes python/requirements.txt`, then `ANKI_PYTHON=<dir>/bin/python` in the worker's environment. Nothing is fetched when the worker starts;
- a folder for the collection on a local disk (`ANKI_FOLDER`): Anki opens it as a SQLite file;
- with `serve` on, the sync server's port free where it listens (`ANKI_SERVE_LISTEN`, else the account's address).

## Quickstart

The account is one address with the sign-in in it, kept in the secret store:

```sh
# check-public: allow-next-line a placeholder address and password, not a host
iii call secrets::set '{"name":"ANKI_SYNC_ACCOUNT","value":"http://me:PASSWORD@10.0.0.5:27701/","consumers":["anki"]}'
iii call configuration::set '{"id":"anki","value":{"serve":true}}'
iii call anki::sync
# { "full_sync": "download", "received": true, … }   the first sync takes the server's copy

iii call anki::notes::add '{"deck":"Spanish","note_type":"Basic","fields":{"Front":"comer","Back":"to eat"}}'
iii call anki::review::next '{"deck":"Spanish"}'
# { "card": { "question": "comer", "answer": "comer\nto eat", … }, "buttons": [{ "rating": "again", "next": "<1m" }, …] }
```

Then point Anki on the phone and the computer at the same address (Preferences → Syncing → Self-hosted sync server, or AnkiMobile's and AnkiDroid's Advanced settings) and sign in with the same username and password. Read [Moving a collection to the server](#moving-a-collection-to-the-server) before the first sync of a device that already has cards.

## Configuration

**From the environment** the worker is started with, because they belong to the machine and no caller of `configuration::set` may change them: another folder, another program to run, another address to send the password to, or another bucket to copy the collection to.

| Variable | Default | What it is |
| --- | --- | --- |
| `ANKI_FOLDER` | none | The folder of the collection (`collection.anki2` and its media), `backups/`, and with `serve` on the sync server's data (`server/`). Unset: every function fails with `NotSetUp` |
| `ANKI_PYTHON` | `python/.venv/bin/python` | A Python with the packages of `python/requirements.txt`: a path, or a JSON list of words |
| `ANKI_ACCOUNT` | `secret://ANKI_SYNC_ACCOUNT` | The secret holding the sync account: the server's address with the username and password in it, as in the Quickstart (a password with `@`, `:` or `/` percent-encoded). The address and the password are one value, so the password only ever goes to the server it was stored with. Empty: the collection does not sync |
| `ANKI_BACKUP_BUCKET` | `files` | The bucket of iii's storage worker each backup is copied to, under `anki/backups/`. Empty: backups stay in the folder only |
| `ANKI_SERVE_LISTEN` | the account's address | Where the sync server listens, `HOST:PORT`, when a proxy in front serves the account's address: `127.0.0.1:27701` behind an HTTPS front such as `tailscale serve`, so the plain-HTTP server is reached on loopback only |

The worker reads that secret only inside its sync client and its sync server; no function returns it, and `anki::sync::status` shows the address without the sign-in. When `connect` can hold an account for a protocol it does not carry itself, the account moves there.

**Settings**, entry `anki` in iii's configuration worker, changed with `configuration::set` while the worker runs:

| Setting | Default | What it does |
| --- | --- | --- |
| `serve` | `false` | Run Anki's sync server for the account. It speaks plain HTTP, so it should listen on loopback (`ANKI_SERVE_LISTEN`) behind an HTTPS front that serves the account's address on a private network; never on a public address. A host name is resolved to the address it listens on |
| `syncEveryMinutes` | `10` | How often the worker syncs on its own; `0` only on demand and after writes |
| `syncAfterWrites` | `true` | Sync within a minute after a write |
| `checkEveryMinutes` | `5` | How often what is due is compared, for the events; `0` never |
| `maxFileMegabytes` | `20` | The largest media file, import or export handed over in one call |

## What it covers

Everything a person does in Anki, and the function for it. 56 functions and 3 events: 47 rows through Anki's own library, 6 that need Anki on a computer (the function refuses and says so), 1 not possible.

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
| FSRS on or off: `anki::fsrs::set` |  |  |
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
| Delete notes: `anki::notes::delete` |  |  |
| Find and replace: `anki::notes::find-replace` |  |  |
| Tags: `anki::tags::list` |  |  |
| Add tags: `anki::tags::add` |  |  |
| Remove tags: `anki::tags::remove` |  |  |
| Rename a tag: `anki::tags::rename` |  |  |
| Browse cards with a search: `anki::cards::find` |  |  |
| Card info, both sides: `anki::cards::get` |  |  |
| Suspend: `anki::cards::suspend` |  |  |
| Unsuspend: `anki::cards::unsuspend` |  |  |
| Bury: `anki::cards::bury` |  |  |
| Unbury: `anki::cards::unbury` |  |  |
| Change deck: `anki::cards::move` |  |  |
| Flag: `anki::cards::flag` |  |  |
| Set due date: `anki::cards::reschedule` |  |  |
| Forget: `anki::cards::forget` |  |  |
| Study the next card: `anki::review::next` |  |  |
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

They are found by comparing with the last check (every `checkEveryMinutes`, after each sync and after each answer here), in this process only: after a restart the first check raises nothing. Parent decks are raised with their subdecks.

`anki::tick` is the worker's own minute tick (keeps the server running, syncs when due, copies backups, raises the events); `anki::on-config-change` re-reads its settings. Every function's input, output and failures are in its contract (`src/contract/`); what each is for is in [`skills/SKILL.md`](https://github.com/JustYannicc/iii-workers/blob/main/workers/anki/skills/SKILL.md).

## How it keeps a person's history safe

A sync that goes wrong can cost years of reviews, so the worker only makes the syncs that cannot:

- **A normal sync merges both ways** and is the only kind it makes on its own, with one exception: it takes the server's copy (after a backup) when nothing here would be lost, that is when nothing waits to be sent, or when this copy holds no notes, cards, reviews, decks, presets or note types of its own.
- **Otherwise a full sync waits for a person.** The sync fails with `FullSyncRequired`, the worker keeps a file, `full-sync-owed`, in its folder, and refuses every write until a sync or `anki::sync::full-download` clears it, with sync switched on or off. (With sync switched off for good, delete that file to write again.) The full-download's dry run lists what would be lost.
- **A full upload** goes only to a server that holds no collection, and only when `anki::sync::full-upload` is called.
- **Before its first sync it writes nothing** (`NotSyncedYet`), so the first sync is never a choice between two collections.
- **A backup** in Anki's own `.colpkg` format comes before the first write after the worker starts and before every full sync, and is copied to the storage bucket within a minute.
- **A change that forces a full sync** in Anki (adding a field or a card template, deleting a note type, changing notes' type) is undone at once and refused with `WouldForceFullSync`. Make those in Anki on a computer.
- **Bulk writes are dry runs** unless `dry_run` is `false`. The dry runs of find-and-replace and import work on a copy of the collection (which takes a few seconds, and the collection's size on disk, for a large one).
- **An edit made elsewhere is not overwritten**: `anki::notes::update` with `expected_modified` fails with `ChangedSince`.

## What stays on this machine, and what does not

- **The collection and its media are files here.** Anki's library opens the collection as a SQLite file and reads and writes media as files, so neither can live in an object store. Media outlives this machine through sync: the sync server and every device keep every file.
- **Backups go to iii's storage worker.** Anki writes them to `backups/` and rotates them (daily, weekly, monthly); each one is copied to `ANKI_BACKUP_BUCKET` under `anki/backups/`. One Anki removed is removed there too, but only one this worker saw in its folder: started on a new machine with an empty folder, it leaves the copies it finds alone.
- **The sync server's data** (with `serve` on) is under `server/`, Anki's own server format. It holds the same collection every device and the worker hold.

## Moving a collection to the server

A new server holds nothing. Its first collection comes from the device with the latest one:

1. Sync the phone with AnkiWeb, then the computer, so the computer has everything both did.
2. Point the computer at the new server and sync: Anki says the server is empty and offers to upload. Upload. Review history, media and options travel with it.
3. Point the phone at the server and sync: choose download.
4. Call `anki::sync`: the worker takes the server's copy.

## Permissions

Reads (decks, note types, notes, cards, due, history, statistics, media, sync status, backups, export) are allowed for agents without approval; `anki::review::next` saves which deck is studied, as opening it in Anki does. Every write needs approval: it changes the collection on every device at the next sync. The events, `anki::tick` and `anki::on-config-change` are the worker's own and denied to agents.

## Observability

Each invocation is one wide event with the operation and the counts it learned (ids, totals, dry run, whether it wrote), never a card's text, a search or the account. The worker keeps every function's input and output out of the engine's traces. Anki's own diagnostics go to the worker's output.
