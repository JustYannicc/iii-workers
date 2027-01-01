# watching

One place for everything a person watches. Each watching service sits behind it as a backend (such as [`plex`](https://github.com/JustYannicc/iii-workers/tree/main/workers/plex) and [`podcasts`](https://github.com/JustYannicc/iii-workers/tree/main/workers/podcasts)), so a viewer or an agent asks one function for the person's lists, subscriptions, what is new and how far they got, across all of them, in one shape. It also keeps the person's own watch history in the engine: each service writes its plays to it, a person reads and corrects them here, and every change is an event to build on, such as a scrobbler, a diary or a "continue watching" row of one's own.

iii ships nothing for this, so the layer is built the way iii builds its own: like `judge` with its `judge-*` providers, it finds the services by function id. A backend serves `<service>::watching::…` functions on the contract `watching/backend` exports, in any language, and is a backend from the moment it starts; the layer never changes for it.

## Install

```sh
iii call compose::add worker=watching
```

It needs iii's `database` worker with one connection (SQLite is enough; the connection named `primary` when there are several) for the history, and one or more service workers, such as [`plex`](https://github.com/JustYannicc/iii-workers/tree/main/workers/plex).

## Quickstart

```sh
iii call watching::lists::list
# { "lists": [ { "service": "plex", "id": "on-deck", "kind": "continue", "name": "On Deck", … } ], "problems": [] }

iii call watching::releases::list since=2026-12-01T00:00:00Z
# { "items": [ newest first, from every service ], "next_cursors": { "plex": "50" },
#   "problems": [ { "service": "plex", "code": "cut_short", "message": "plex has more; pass next_cursors[\"plex\"] back as cursors to read on." } ] }

iii call watching::history::list service=plex finished=true limit=10
# { "events": [ { "id": "…", "item": { "title": "…", "url": "…" }, "at": "…", "finished": true, … } ], "next_cursor": "…" }
```

A call that asks several services answers what each gave, and a `problems` entry for each that could not: no worker for it, a sign-in that ended (with the link a person opens), a refusal, too slow (`timed_out`), on an older contract version (`backend_outdated`) or a newer one (`layer_outdated`), or with more than one page (`cut_short`: pass `next_cursors` back as `cursors`, and the next call reads on from those sources only); a releases answer that left out sources the service would not show has a `skipped` problem saying how many. No service's answer is dropped without a problem saying so; a call with a `cursors` key that cannot name a service (`service` or `service/account`) is refused by that key, one with empty `cursors` too (an answer with empty `next_cursors` was the last page), and a cursor whose source did not answer comes back in `next_cursors`.

`accounts` asks several connected accounts of one service at once (`{"plex": ["home", "parents"]}`); what comes back carries its `account`, and `next_cursors` and problems are keyed `service/account`. Without a choice for a service, the layer reads the accounts that service suggests, or its default account if it suggests none. YouTube suggests every connected account with a channel. Pass a list's `account` back with its `service` and `id` when reading or changing it. An item is one thing by its `service`, `account` and `id` together: ids are unique only within a service and account (two Plex servers reuse them).

## Configuration

Entry `default-watching` in the default Compose namespace (`watching` when started directly), changed with `configuration::set` while it runs.

| Setting | Default | What it does |
| --- | --- | --- |
| `finished_fraction` | `0.9` | How much of an item a play must reach to count as finished, when the service does not say |
| `merge_minutes` | `60` | A play of the same item without the same key, within this many minutes of the last one (plus the item's length), is the same play |
| `my_viewers` | `[]` | The viewer names the person's own plays carry, for services several people watch through: only their plays finish what waits |
| `service_timeout_seconds` | `20` | How long a call to several services waits for each before it reports that one under `problems`; at most 25, below the 30 seconds a caller waits |

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `watching::services::list` | The services on the engine, which operations each serves, and the contract version each speaks |  |
| `watching::lists::list` | The person's lists on every service: watch later, watchlists, playlists, On Deck |  |
| `watching::list-items::list` | One list's items, and under `problems` what the service left out of them | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider` |
| `watching::list-items::add`, `watching::list-items::remove` | Change a list in the service itself | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider` |
| `watching::subscriptions::list` | Channels, streamers, creators and memberships, across services |  |
| `watching::releases::list` | What came out since a moment from everything followed, newest first. Check `problems` even on the last page for skipped sources or missing releases |  |
| `watching::progress::get`, `watching::progress::set` | Where the person stands in items, in the service; a change is read back (see [What a service was told](#what-a-service-was-told)) | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider` |
| `watching::watched::set` | Marks an item watched or not in the service, and reads it back | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider` |
| `watching::history::record` | Keeps a play, or moves one on | `HistoryUnavailable` |
| `watching::history::list`, `watching::history::get` | The history, newest first, filtered; one play | `NoSuchPlay`, `HistoryUnavailable` |
| `watching::history::correct` | Change a play | `NoSuchPlay`, `HistoryUnavailable` |
| `watching::history::forget` | Leave a play out of every read, on the person's approval of exactly that call, which names it and when it began, in UTC (it stays on disk: see [Forgetting a play](#forgetting-a-play)) | `NeedsPersonApproval`, `NotThatPlay`, `NoSuchPlay`, `HistoryUnavailable` |
| `watching::history::import` | Read a service's own history into this one, 1000 plays a call unless `most` says otherwise: `next_cursor`, passed back as `cursor`, goes on with the rest in the service's order, and null means that nothing is left to read; `problems` says what the service could not give | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider`, `HistoryUnavailable` |
| `watching::archives::import` | Brings another tracker's plays, ratings and lists in (see [Moving from another tracker](#moving-from-another-tracker)) | `HistoryUnavailable` |
| `watching::archives::list` | The archives brought in, and how much each holds | `HistoryUnavailable` |
| `watching::archives::remove` | Deletes for good exactly what an archive brought | `HistoryUnavailable` |
| `watching::ratings::list` | The person's own ratings kept here, 0 to 10, newest first. Pass `next_offset` as `offset` for the next page, until null | `HistoryUnavailable` |
| `watching::later::save`, `watching::later::remove` | Keeps a thing of any service for later, with why and a place in the queue; takes it off again (see [Later and what to play next](#later-and-what-to-play-next)) | `HistoryUnavailable` |
| `watching::later::list` | Everything that waits, across every service, each thing once | `HistoryUnavailable` |
| `watching::next::list` | A few things to play next, with what is known for choosing | `HistoryUnavailable` |
| `watching::availability::get` | Whether a thing is out, which services have it, and where it was asked for (see [Out, here, asked for](#out-here-asked-for)) | `HistoryUnavailable` |
| `watching::requests::record`, `watching::requests::withdraw`, `watching::requests::list` | Writes down that a thing was asked for somewhere, takes that back, and lists it; none of them asks anybody | `HistoryUnavailable` |
| `watching::on-watch` | The event raised at most once for each change to the history |  |

A change to a list, progress or the watched state, `watching::history::import`, `watching::history::forget`, `watching::requests::withdraw` and `watching::archives::remove` refuse a call with a field they do not take, name the field and change nothing. The writes that take a whole item, `watching::history::record` among them, and a service's own `<service>::watching::…` leave such a field out instead: a newer worker may send one.

`NotOffered` names something the person can do in the service's own app that the backend does not do, why, and the route it needs. `NotPossible` names something the service itself does not do, and why. `ServiceFailed` carries a `code` and, when only the person can fix it, a `sign_in_url`; the layer knows `sign_in_required`, `account_not_found`, `refused`, `unavailable`, `unexpected` and `not_found`, and a service may send a snake_case code of its own (such as `quota_exceeded`), which a caller that does not know it treats as `unexpected`. `NoProvider` means no worker on the engine serves that service's function. `HistoryUnavailable` says what kind of database failure it was (`its database failed the statement (UniqueViolation)`, or a row that does not read as a play) and never what the database said: a database's message can hold the statement and the values of the row it refused, and a row's schema error quotes the row, while the reason reaches the caller and the wide event. Every value in a statement is a bound parameter.

## The shapes

- **Item**: `service`, `account` (the account the service read through), `id` (the service's own, passed back as it is), `kind` (movie, episode, show, season, video, stream, clip, audiobook, article, post, other), `title`, `url` that opens it in the service's app or site, `plays_in`, and what is known of `channel`, `show` (title, season, episode), `duration_seconds`, `published_at` (when it came out or was added), `released_at` (when it came out or will, where the service tells the two apart), `thumbnail`, `live`, and `external_ids` (imdb, tmdb, tvdb, …) to tell the same film apart across services.
- **List**: `service`, `account`, `id`, `kind` (watch_later, watchlist, playlist, continue, liked, other), `name`, `editable`, `count`.
- **Subscription**: `service`, `account`, `id`, `kind` (channel, show, creator, membership, other), `name`, `url`, `paid`, `tier`, `live`, `since`.
- **Progress**: `service`, `item_id`, `position_seconds`, `duration_seconds`, `finished`, `updated_at`.
- **Play** (what a service reports) and **WatchEvent** (what the history keeps): the item, `started_at`, `at`, `position_seconds`, `fraction`, `finished`, `began`, `intent`, `device`, `viewer`, the service's `key` for the play, `source` (live, import, manual), `corrected`, `corrected_fields`, `note`. Times carry their offset (`Z` or `+01:00`).

## What a service was told

`watching::progress::set` and `watching::watched::set` change the service, and then ask it where the person stands now. `check.holds` says what came back:

- `yes`: it is as asked, within 15 seconds (or half the position, near the start). A position in the last part of an item may come back as finished.
- `no`: the service took the call and says otherwise, also a second later where it answered again in time; `progress` is what it said.
- `unknown`: it could not be read back, and `why` says whether the service cannot say it at all, or failed or was too slow this time. The change itself went through, so look before making it again.

## Out, here, asked for

`watching::availability::get` takes an item and gives answers that are easily taken for one another:

- `release`: `scheduled` while its day is to come, `released` after, `unknown` when nothing says. The day comes from `released_at`, first the item's own, then that of a service that has it. Without one, a `published_at` in the past, which may be when the thing was added, says that it is out and not since when; a stream is announced before it begins, so of one it says nothing.
- `here`: the thing as each service that has it gives it. A service is asked through `<service>::watching::items::find`, which a backend may serve and need not; only Plex does today, and a service that does not is named nowhere in the answer. What it finds counts only when it shares an exact id with the item.
- `not_found`: the services that looked and found nothing, with `looked_in` (such as the one Plex server used of several) and `looked_up`, false when only the title was searched. With `more: true` there may be copies the search did not look at and availability is unknown. Even a complete search can miss it: a server can hold a film it matched to no catalogue. A show that is there says nothing of which episodes are.
- `requests`: where it was asked for. This layer reaches nobody who fills a server, so a request is what somebody wrote down with `watching::requests::record`, one line for a thing and a place. Two lines that turn out to be one thing, by an id it has gained, become one with the first day and everything said; the ids of shared catalogues are what is kept to tell that, so a thing without any is known only by the id its last recording gave. It stays open when the thing arrives, since `here` says so.

## How the history keeps plays

One play can reach the history by several routes, such as Plex's live session and later its history entry, so a report joins a play already kept when it is the same play:

1. the last play that already holds the report's `key` for the same item, whatever its state; one that had finished stays as it was when the service later says `finished: false` under the same key, since the person began again, and the report is a new play (one the person had forgotten stays forgotten, and the new one shows);
2. else the nearest play of the same item and `viewer` that is either
   - not forgotten, within `merge_minutes` plus the item's length, holding no other key of the same kind (`history:…` and `history:…` are two plays, however close) unless the report continues it (a film stopped and resumed in a new session), and not finished before the report's play began (a rewatch is a new play); or
   - forgotten, and the report could still belong to it: from five minutes before it began to as long after it was last seen as it had left to run, and five minutes more. It absorbs the report and stays forgotten.

The account a service names is kept on the play but not matched on, so a play followed live and the same play imported under another name for the same sign-in stay one.

A forgotten play resumed in a new session stays forgotten: the rest of it is the same viewing.

Otherwise it is a new play. The look and the write are one transaction, so two reports of a new play arriving together make one play.

- A play is finished when the service says so, or when it reached `finished_fraction`. Once finished it stays finished.
- What a person corrected (`at`, `started_at`, `finished`, `position_seconds`, `item`, `began`, `intent`) is locked: later reports change the rest, never those. A note locks nothing.
- `viewer` keeps people apart: a service whose plays of more than one person reach the engine sets it uniquely per person (Plex: server id and user id). Plays without one are the engine owner's.
- A correction that moves a play to another service, or its times to another day while it is still being reported, can leave later reports of it unmatched: correct a play once it has ended.
- It lives in one table, `watching_plays`, made at start if missing. What archives brought is told apart in `watching_archive_plays`; ratings and the lists kept here are in `watching_ratings`, `watching_own_lists` and `watching_own_list_items`, why a thing was saved in `watching_saved`, and what was asked for in `watching_requests`.

### How it began, and whether it was meant

Two facts, kept apart:

- `began`: `picked`, `resumed`, `autoplay` or `automation`, as whoever reports the play knows it. The first report that knows is kept.
- `intent`: `deliberate` or `incidental`. A report may guess, the newest guess counts, and what the person says with `watching::history::correct` stands over every guess. `null` there says that nobody can tell.

Neither is worked out from the other here: something that began by itself may have been watched on purpose. What nobody has said yet is `watching::history::list` with `intent: "unknown"`, to ask the person about; one they answered with `null` is not in it, and `corrected_fields` names what they said themselves. A new guess alone raises no `watching::on-watch`. An archive's guess stays with the archive's copy when a service's play stands before it.

### Forgetting a play

`watching::history::forget` deletes nothing. It sets `forgotten` on the play's row in `watching_plays`: the row stays in the database with its item, times, device and viewer, and every read leaves it out. It is kept so the play stays gone: a later report of the same viewing, from a service following plays live or from an import of the service's history, joins the forgotten row instead of making a new play.

Nothing in this worker brings a forgotten play back, so it is a deletion for good to the person (`onBehalf: "deletes_for_good"`): it runs only once they approved exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)); put it in its `always_ask`. The call carries the play's title and when it began, `title_now` and `started_at_now` from `watching::history::get`, which the person reads and the worker checks first (`NotThatPlay` otherwise).

Erasing a play for good takes more than this worker does:

1. Remove it from the service's own history first, in the service's app. Once its row is gone, the next import or look brings it back as a new play.
2. Delete its row from `watching_plays` in the database the `database` worker's connection points at, then have the database rewrite the freed space (`VACUUM` on SQLite): a deleted row can stay readable in the file until then.
3. Deal with the copies outside the table: backups or snapshots of that database, and whatever observers of `watching::on-watch` kept, since each event raised for the play carried its item. The engine's traces hold no payloads (see [Observability](#observability)), and its wide events only the play's id.

## Later and what to play next

The person says "save this", "this one next" or "what now?", whatever the service. Nothing here plays anything, and nothing here changes a service's own lists.

```sh
iii call watching::later::save --json '{ "item": { …as a function of its service gave it }, "why": "for Sunday", "place": 1 }'
iii call watching::next::list most_seconds=3600
# { "suggestions": [ { "item": …, "place": 1, "why": "for Sunday", "progress": …, "show_so_far": …, "service_here": true } ],
#   "left_out": { "finished": 3, "not_out": 1, "other_kind": 0, "taken_off": 0, "too_long": 2 }, "total": 14, "problems": [] }
```

- **Two lists kept here.** Later, and Up next, the queue. A thing is on one of them at most; `place` puts it in the queue at that number and `null` takes it out again. Both show in `watching::lists::list` under the service `watching`.
- **The services' lists too.** Every service's Watch Later and watchlists are read as they are at that moment, up to 200 things of each, and never copied. The same thing on two of them is one entry, and `on` names every list it is on. A list that could not be read, or was longer, is under `problems`.
- **What is one thing.** The same id in one account, or a shared catalogue id (imdb, tmdb, …), also by way of a third. Never a name alone: a remake has its film's. So a film that two services list without a common catalogue id shows twice; an episode whose service gives no numbers goes by its id alone, and several saved lines that turn out to be one thing become one, with every reason; a double can be taken off by hand, a lost one cannot be seen.
- **Finished things leave by themselves.** What the history has finished since it was saved is left out and counted under `finished`. It is worked out on every read, so correcting or forgetting that play brings the thing back. Where a service does not say when a thing was put on its list, having finished it at any time counts; saving it here makes it wait again, even while the play that finished it still runs its credits. A whole show or season is never played as such, so it leaves by hand only.
- **Whose plays.** Plays that name no viewer are the person's, and so are those of a service that names a single one while `my_viewers` is empty. Else only the names in the setting `my_viewers` count, written as `watching::history::list` gives them; while none of a service's viewers is in it, such a play finishes nothing and a `several_viewers` problem says so.
- **Taken off stays off.** `watching::later::remove` keeps the line, so a service's list that still holds the thing does not bring it back; it is counted under `taken_off`. Saving it does.
- **What to play next** is the queue in its order, then Later with the newest first. It scores nothing: it says how far the last play got, whether an episode follows the last finished one of its show, why the thing was saved, and whether its service's worker runs here. On Later, what its service gives a release still to come is left out and counted under `not_out`; in the queue it stays, marked. Whether a stream is live right now is not known here.

## Moving from another tracker

`watching::archives::import` takes what another tracker kept: plays, ratings and lists, up to 500 of each a call, under an archive's name such as `ryot`. Each play, rating and list carries the archive's own id for it (`key`).

- **Once.** The same call again adds nothing. What changed in the old tracker since (a play left half way and then finished, a rating, a list's name) is `updated`, unless the person changed it here; nothing is taken away because the old tracker no longer has it.
- **No doubles.** A play the history has from a service already is `matched`: the same film or episode, by a shared catalogue id or else by its title (an episode's show, season and number), within `merge_minutes` plus its length. The archive's copy is written and hidden behind the service's, one for one, so a rewatch, which begins after the other play ended, stays a play of its own; where the two disagree on whether it was finished, the service's stands and it is counted under `conflicts`. It works the other way round too: a play a service reports or imports later takes the place of the archive's, and what the person changed on that one carries over. Two finished plays in the archive that end closer together than the item runs are one viewing noted twice (`repeated`), and the second is hidden.
- **What it cannot tell.** Without a shared catalogue id, a title in another language is another title. A service's play the person had moved to another item or time before the import is not recognised as the archive's. The same film twice in a row, each time kept by another tracker that gives no start, reads as one viewing. An archive's plays name no viewer: they match a service's plays while those are of one viewer, and where a service has several, give the archive's plays the person's `viewer`.
- **Dry run.** `dry_run` answers the same counts and writes nothing. Give all plays of one item in one call, or a dry run cannot see the repeats among them.
- **Undo.** `watching::archives::remove` deletes the archive's own rows and nothing else: what a service recorded was never changed for it. Plays the person corrected, noted or forgot stay (`kept`) unless `even_changed`.
- **Quiet.** None of it raises `watching::on-watch`: what was watched years ago is no news.

The archive's lists are kept here and show in `watching::lists::list` under the service `watching`, beside every service's own; so `watching::services::list` names `watching` itself too. An item taken off one stays off when the archive is brought in again. Items are told apart by service, account and id. Where several of a list share an id, `add` and `remove` change none and refuse with `NotOffered`, unless `item_service` and `item_account` say whose item is meant, as the list gives them (no `item_account` for an item that has none).

### From Ryot

[`archives/`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching/archives) moves a person's [Ryot](https://github.com/IgnisDa/ryot) (version 10) over: films and episodes with their times, whether they were finished and how far, ratings, and every list but the three Ryot fills by itself from the plays (Completed, In Progress, Monitoring). Books, games and the rest are counted under `left_out`, not moved. Items are named in TMDB. Ryot must hold one person.

```sh
# 1. Ryot's database, read only, into one private file.
umask 077
psql -X -q -t -A -v ON_ERROR_STOP=1 -f archives/ryot.sql > ryot.ndjson
# 2. What the file holds. Asks no engine.
node archives/bring.ts count ryot.ndjson
# 3. What it would do, then do it, then again: the second time adds nothing.
node --env-file=../../.env archives/bring.ts dry-run ryot.ndjson
node --env-file=../../.env archives/bring.ts import ryot.ndjson
node --env-file=../../.env archives/bring.ts import ryot.ndjson
# To take it out again.
node --env-file=../../.env archives/bring.ts undo-dry-run
node --env-file=../../.env archives/bring.ts undo
```

Where a service's plays are of several viewers, name the person's after the file (`bring.ts import ryot.ndjson <viewer>`). It prints counts only, never a title, over one connection to the engine at `III_URL`. Delete the file once you are done.

## Adding a service

A backend serves, under its own name, the functions of the contract `watching/backend` exports: `<service>::watching::version` and any of the ten operations (`lists::list`, `list-items::list`, `list-items::add`, `list-items::remove`, `subscriptions::list`, `releases::list`, `progress::get`, `progress::set`, `watched::set`, `history::list`), each marked internal. Their request and response formats are in the published contract (`engine::functions::info` on a running layer, or `src/provider.ts`). In TypeScript on `iii-effect`:

```ts
import { Effect } from "effect";
import { implement, serve } from "iii-effect";
import {
  NotOffered,
  providerContracts,
  providerFailures,
  versionLive,
} from "watching/backend";

const watching = providerContracts("example");
export const listsLive = implement(
  watching.lists,
  ({ account, cursor, limit }) =>
    providerFailures("example")(
      /* one request through connect, mapped to the List shape */
    )
);
// Something the service's own app does that this worker does not: say why, and the route it needs.
export const progressLive = implement(watching.progress, () =>
  Effect.fail(
    new NotOffered({
      capability: "resume positions",
      reason: "…",
      route: "…",
      service: "example",
    })
  )
);
serve(
  versionLive("example"),
  listsLive,
  progressLive /* , the service's own functions */
);
```

A backend with a console page of its own imports its contracts from `watching/backend-contracts`, which needs no Node.

`watching::services::list` shows it at once. Record plays with `watching::history::record` as they happen, and serve `history::list` for `watching::history::import`. A list a backend cannot finish in one answer returns `next_cursor`; the layer passes it back as `cursor`.

A backend that could read only a part says so instead of leaving it out silently: `incomplete` (`code` and `reason`) on `lists::list`, `list-items::list`, `subscriptions::list`, `releases::list` and `history::list`, and `skipped` on `history::list` for plays the service gives too little to keep, such as no time. The layer passes both on as `problems`.

- `providerFailures("<service>")` wraps a handler so connect's failures (`SignInRequired`, `ServiceRefused`, …) reach the layer as `ServiceFailed` with the right `code` and `sign_in_url`; a 429 or 5xx is `unavailable`.
- `withWatching(implementations, settings?, layer?)` from `watching/testing` serves the layer on a test worker with the history on an in-memory database, so a service's tests call `watching::…` against its real handlers.
- `scanForLeaks(texts, site, known)` from `watching/testing` finds what would show a reader how a service is reached: an address, a host other than the service's own public site, a path, a credential's name, or a bare identifier neither the service nor the layer publishes (`layerNames()`); a product name its prose uses, such as YouTube, goes into `products` (or `known`, calling `scanForLeaks` directly), and a name another package publishes in its contracts, such as person-approval's failure and reasons, into `shared`. `serviceTexts({ contracts, settings, products, shared, root, skip })` gathers everything a service writes from its folder (its contracts' schemas, its settings, every file under `src/` and `tests/`, its manifest, its permissions, README and skill), the names it may write, the names it publishes beyond the layer's, and which files it read; `contractTexts`, `sourceStrings`, `fileText` and `yamlText` are its parts.

**Optional operations.** A backend may also serve `items::find` for availability and `accounts::list` for reads across services. Both are in `providerContracts` and omitted from `backendContracts`. The layer asks `<service>::watching::accounts::list` with `{}` for `{ accounts: string[] }`, the default first, only on a first page with no accounts named for that service. Each name acts like an entry in `accounts`, including for Later. If the operation is absent, fails, times out or gives no names, the layer asks once without an account. If that read fails, its own problem explains why. If it succeeds after a failed or timed-out lookup, a problem says why only the default account was read. A call that takes a single `account`, including every write to a service, never asks for suggestions.

**Versions.** `CONTRACT_VERSION` is 1, the contract as first published (every read naming its `account` included). An addition a backend may ignore (a new optional input or output field, a new operation) keeps it; anything else raises it. The layer asks only backends that answer `<service>::watching::version` with its own version, on every call: one on an older version (or none) is reported as `backend_outdated`, one on a newer version as `layer_outdated` (a problem, or a `ServiceFailed` with that code for a call to one service), and neither is called, so a mismatch degrades to a named problem rather than a wrong answer or a change it misreads. A version is read once a minute at most, so for up to a minute after a backend is updated to another version the layer still calls it as before.

**Deadlines.** Each service gets `service_timeout_seconds` for its part of a call, including its version and any account lookup. Each of those two steps may take at most a quarter of the deadline. The service's reads share the time left. In a call to several services each runs on its own deadline, so a slow one never shortens another's. An import gives each page the remainder left after the version, so an import of many pages takes longer than the setting in all. A version that does not come in time is `timed_out`, not outdated. `watching::progress::set` and `watching::watched::set` take up to 4 seconds more to read the change back.

**Events.** A backend that raises events about content in the service (a new release, a change to a list) follows the nine rules for events in [iii-effect-adapters' Changes](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect-adapters/README.md#changes), the one place they are written: at least once, an `event_id` that depends only on the change, a starting point and then only what was raised, nothing lost silently, raising again bounded by what a failure proves, giving up being final, a full due list holding the look, an unreadable record stopping the look, and what an event carries. A backend that polls gets all nine from `changes()`.

A signal of the moment is not such an event and carries no `event_id`. `watching::on-watch` is raised at most once for each change to the history, right after it is written. A raise that fails is logged with a warning and dropped, and a crash between the write and the raise loses it; the history itself is what `watching::history::list` reads back. A backend's play signal, such as Plex's `plex::on-play`, is also a signal of the moment with no `event_id`; the backend's README says when it is raised.

**A backend in another language.** Any iii worker can be one: register the functions above with the request and response formats of the contract, answer `{"version": 1}` from `version`, answer each read with the `account` it read through (the default's name when none was named), and answer successes as plain JSON. To fail with one of the contract's failures, fail the invocation (with whatever error code the SDK uses; iii passes it on as `invocation_failed`) and make its message exactly this JSON, compact on one line, beginning with `{"iii-effect":1,`, `origin` being the id of the function that was called:

```json
{
  "iii-effect": 1,
  "origin": "example::watching::lists::list",
  "failure": {
    "_tag": "ServiceFailed",
    "code": "quota_exceeded",
    "reason": "the day's quota is spent",
    "service": "example"
  }
}
```

- `_tag` is `ServiceFailed` (with `code`, `reason`, `service`, optional `sign_in_url`), `NotOffered` (`capability`, `reason`, `route`, `service`) or `NotPossible` (`capability`, `reason`, `service`).
- `code` matches `^[a-z][a-z0-9_]*$`: one of the layer's (`sign_in_required`, `account_not_found`, `refused`, `unavailable`, `unexpected`, `not_found`) or one of the service's own, such as `quota_exceeded`, which reaches the caller as it is.
- The layer's own problem codes (`not_offered`, `not_possible`, `timed_out`, `backend_outdated`, `layer_outdated`, `cut_short`, `skipped`) are reserved: a service sending one is passed on as `unexpected`.
- A lists answer may carry `incomplete`, a code and a reason, when only a part of the service could be read: the lists it gives stand, and the layer adds the problem beside them. What is wrong with the account itself (`sign_in_required`, `account_not_found`) fails the call instead, so its link is not lost.
- A releases answer may carry `skipped`, the number of sources (channels, feeds) the service would not show and left out; above 0, the layer adds a `skipped` problem for that service.
- Any other failure, or a message that is not this JSON, reaches the caller as the service being `unavailable`.

## Permissions

Reads may be open to agents. Saving for later and taking it off again are open too: they touch only the lists kept here. Changing a list, progress or watched state changes the person's own things in the service (`onBehalf: "nobody_else"`, here and on every backend's `<service>::watching::…`): what a service shows the person's friends of them follows the person's own privacy setting there, which these calls do not send. The history is the person's own record too; forgetting a play in it asks the person itself (above). Agents should still ask before changing any of them. `watching::archives::remove` deletes for good and is no agent's to call: a person undoes an import with the command above, so it asks nobody, and agent-guard's default list and this worker's rules both refuse agents. `watching::on-config-change` is denied. `watching::on-watch` is private: only the worker raises it, and a chat may observe it.

## Observability

Each invocation is one wide event: the services asked, the problems by service and code, the play's id and what changed. What was watched stays out of the engine's traces (`III_DISABLE_TRACE_PAYLOADS`).
