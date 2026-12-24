# watching

One place for everything a person watches. Each watching service sits behind it as a backend (today [`plex`](https://github.com/JustYannicc/iii-workers/tree/main/workers/plex)), so a viewer or an agent asks one function for the person's lists, subscriptions, what is new and how far they got, across all of them, in one shape. It also keeps the person's own watch history in the engine: each service writes its plays to it, a person reads and corrects them here, and every change is an event to build on, such as a scrobbler, a diary or a "continue watching" row of one's own.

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

A call that asks several services answers what each gave, and a `problems` entry for each that could not: no worker for it, a sign-in that ended (with the link a person opens), a refusal, too slow (`timed_out`), on an older contract version (`backend_outdated`) or a newer one (`layer_outdated`), or with more than one page (`cut_short`: pass `next_cursors` back as `cursors`, and the next call reads on from those sources only); a releases answer that left out sources the service would not show has a `skipped` problem saying how many. No service's answer is dropped without a problem saying so; a `cursors` key that cannot name a service (`service` or `service/account`) is dropped, and a cursor whose source did not answer comes back in `next_cursors`.

`accounts` asks several connected accounts of one service at once (`{"plex": ["home", "parents"]}`); what comes back carries its `account`, and `next_cursors` and problems are keyed `service/account`. An item is one thing by its `service`, `account` and `id` together: ids are unique only within a service and account (two Plex servers reuse them).

## Configuration

Entry `default-watching` in the default Compose namespace (`watching` when started directly), changed with `configuration::set` while it runs.

| Setting | Default | What it does |
| --- | --- | --- |
| `finished_fraction` | `0.9` | How much of an item a play must reach to count as finished, when the service does not say |
| `merge_minutes` | `60` | A play of the same item without the same key, within this many minutes of the last one (plus the item's length), is the same play |
| `service_timeout_seconds` | `20` | How long a call to several services waits for each before it reports that one under `problems`; at most 25, below the 30 seconds a caller waits |

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `watching::feeds::parse` | Read a page of public RSS episodes from XML | `FeedRefused` |
| `watching::services::list` | The services on the engine, which operations each serves, and the contract version each speaks |  |
| `watching::lists::list` | The person's lists on every service: watch later, watchlists, playlists, On Deck |  |
| `watching::list-items::list` | One list's items | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider` |
| `watching::list-items::add`, `watching::list-items::remove` | Change a list in the service itself | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider` |
| `watching::subscriptions::list` | Channels, streamers, creators and memberships, across services |  |
| `watching::releases::list` | What came out since a moment from everything followed, newest first |  |
| `watching::progress::get`, `watching::progress::set` | Where the person stands in items, in the service | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider` |
| `watching::watched::set` | Marks an item watched or not in the service | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider` |
| `watching::history::record` | Keeps a play, or moves one on | `HistoryUnavailable` |
| `watching::history::list`, `watching::history::get` | The history, newest first, filtered; one play | `NoSuchPlay`, `HistoryUnavailable` |
| `watching::history::correct` | Change a play | `NoSuchPlay`, `HistoryUnavailable` |
| `watching::history::forget` | Leave a play out of every read, on the person's approval of exactly that call, which names it and when it began, in UTC (it stays on disk: see [Forgetting a play](#forgetting-a-play)) | `NeedsPersonApproval`, `NotThatPlay`, `NoSuchPlay`, `HistoryUnavailable` |
| `watching::history::import` | Read a service's own history into this one, 1000 plays a call unless `most` says otherwise | `NotOffered`, `NotPossible`, `ServiceFailed`, `NoProvider`, `HistoryUnavailable` |
| `watching::on-watch` | The event raised at most once for each change to the history |  |

`NotOffered` names something the person can do in the service's own app that the backend does not do, why, and the route it needs. `NotPossible` names something the service itself does not do, and why. `ServiceFailed` carries a `code` and, when only the person can fix it, a `sign_in_url`; the layer knows `sign_in_required`, `account_not_found`, `refused`, `unavailable`, `unexpected` and `not_found`, and a service may send a snake_case code of its own (such as `quota_exceeded`), which a caller that does not know it treats as `unexpected`. `NoProvider` means no worker on the engine serves that service's function. `HistoryUnavailable` says what kind of database failure it was (`its database failed the statement (UniqueViolation)`, or a row that does not read as a play) and never what the database said: a database's message can hold the statement and the values of the row it refused, and a row's schema error quotes the row, while the reason reaches the caller and the wide event. Every value in a statement is a bound parameter.

## Public podcast and audiobook feeds

Pass public RSS 2.0 `xml` to `watching::feeds::parse`. It makes no network calls and stores nothing. Never supply private feeds or signed links. Each page reads the whole document again, up to 524,288 characters, 16,384 elements and 32 levels. The channel needs a title of at most 1,024 characters. Pass `next_cursor` back as `cursor` with unchanged XML and feed identity for another page of up to `limit` episodes (1–50, default 50). A changed document or invalid cursor gives `stale_cursor`. Start again from the first page.

A channel's Podcasting 2.0 GUID (UUIDv5) follows a move. Without one, supply a stable `feed_key` for that feed and its aliases or get `missing_feed_id`. Switching between the two changes identity. The channel's `medium` preserves values such as `audiobook` and defaults to `podcast`. Invalid XML, a document type declaration, ambiguous fields or a malformed channel GUID give `invalid_feed`.

Each episode has a watching `item` with service `rss`. Use its opaque `id` as the source id across edits. It depends on the feed identity and the trimmed, case-sensitive RSS item GUID. A repeated GUID gives `duplicate_item` for the whole document. The document-wide `skipped` counts items missing a GUID, title or usable enclosure.

Enclosures and Podcasting 2.0 chapter and transcript links need a type and an HTTPS URL without credentials, query or fragment. All feed content is untrusted, including the first enclosure returned as the item URL. Apply the fetcher's address checks before any request. A URL or item id gives no assurance of availability, timing or matching bytes. Bind clips to the exact recording separately.

## The shapes

- **Item**: `service`, `account` (the default's name when the call named none), `id` (the service's own, passed back as it is), `kind` (movie, episode, show, season, video, stream, clip, post, other), `title`, `url` that opens it in the service's app or site, `plays_in`, and what is known of `channel`, `show` (title, season, episode), `duration_seconds`, `published_at`, `thumbnail`, `live`, and `external_ids` (imdb, tmdb, tvdb, …) to tell the same film apart across services.
- **List**: `service`, `account`, `id`, `kind` (watch_later, watchlist, playlist, continue, liked, other), `name`, `editable`, `count`.
- **Subscription**: `service`, `account`, `id`, `kind` (channel, show, creator, membership, other), `name`, `url`, `paid`, `tier`, `live`, `since`.
- **Progress**: `service`, `item_id`, `position_seconds`, `duration_seconds`, `finished`, `updated_at`.
- **Play** (what a service reports) and **WatchEvent** (what the history keeps): the item, `started_at`, `at`, `position_seconds`, `fraction`, `finished`, `device`, `viewer`, the service's `key` for the play, `source` (live, import, manual), `corrected`, `note`. Times carry their offset (`Z` or `+01:00`).

## How the history keeps plays

One play can reach the history by several routes, such as Plex's live session and later its history entry, so a report joins a play already kept when it is the same play:

1. a play that already holds the report's `key` for the same item, whatever its state;
2. else the nearest play of the same item and `viewer` that is either
   - not forgotten, within `merge_minutes` plus the item's length, holding no other key of the same kind (`history:…` and `history:…` are two plays, however close) unless the report continues it (a film stopped and resumed in a new session), and not finished before the report's play began (a rewatch is a new play); or
   - forgotten, and the report could still belong to it: from five minutes before it began to as long after it was last seen as it had left to run, and five minutes more. It absorbs the report and stays forgotten.

The account a service names is kept on the play but not matched on, so a play followed live and the same play imported under another name for the same sign-in stay one.

A forgotten play resumed in a new session stays forgotten: the rest of it is the same viewing.

Otherwise it is a new play. The look and the write are one transaction, so two reports of a new play arriving together make one play.

- A play is finished when the service says so, or when it reached `finished_fraction`. Once finished it stays finished.
- What a person corrected (`at`, `started_at`, `finished`, `position_seconds`, `item`) is locked: later reports change the rest, never those. A note locks nothing.
- `viewer` keeps people apart: a service whose plays of more than one person reach the engine sets it uniquely per person (Plex: server id and user id). Plays without one are the engine owner's.
- A correction that moves a play to another service, or its times to another day while it is still being reported, can leave later reports of it unmatched: correct a play once it has ended.
- It lives in one table, `watching_plays`, made at start if missing.

### Forgetting a play

`watching::history::forget` deletes nothing. It sets `forgotten` on the play's row in `watching_plays`: the row stays in the database with its item, times, device and viewer, and every read leaves it out. It is kept so the play stays gone: a later report of the same viewing, from a service following plays live or from an import of the service's history, joins the forgotten row instead of making a new play.

Nothing in this worker brings a forgotten play back, so it is a deletion for good to the person (`onBehalf: "deletes_for_good"`): it runs only once they approved exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)); put it in its `always_ask`. The call carries the play's title and when it began, `title_now` and `started_at_now` from `watching::history::get`, which the person reads and the worker checks first (`NotThatPlay` otherwise).

Erasing a play for good takes more than this worker does:

1. Remove it from the service's own history first, in the service's app. Once its row is gone, the next import or look brings it back as a new play.
2. Delete its row from `watching_plays` in the database the `database` worker's connection points at, then have the database rewrite the freed space (`VACUUM` on SQLite): a deleted row can stay readable in the file until then.
3. Deal with the copies outside the table: backups or snapshots of that database, and whatever observers of `watching::on-watch` kept, since each event raised for the play carried its item. The engine's traces hold no payloads (see [Observability](#observability)), and its wide events only the play's id.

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

`watching::services::list` shows it at once. Record plays with `watching::history::record` as they happen, and serve `history::list` for `watching::history::import`. A list a backend cannot finish in one answer returns `next_cursor`; the layer passes it back as `cursor`.

- `providerFailures("<service>")` wraps a handler so connect's failures (`SignInRequired`, `ServiceRefused`, …) reach the layer as `ServiceFailed` with the right `code` and `sign_in_url`; a 429 or 5xx is `unavailable`.
- `withWatching(implementations, settings?, layer?)` from `watching/testing` serves the layer on a test worker with the history on an in-memory database, so a service's tests call `watching::…` against its real handlers.
- `scanForLeaks(texts, site, known)` from `watching/testing` finds what would show a reader how a service is reached: an address, a host other than the service's own public site, a path, a credential's name, or a bare identifier neither the service nor the layer publishes (`layerNames()`); a product name its prose uses, such as YouTube, goes into `products` (or `known`, calling `scanForLeaks` directly), and a name another package publishes in its contracts, such as person-approval's failure and reasons, into `shared`. `serviceTexts({ contracts, settings, products, shared, root, skip })` gathers everything a service writes from its folder (its contracts' schemas, its settings, every file under `src/` and `tests/`, its manifest, its permissions, README and skill), the names it may write, the names it publishes beyond the layer's, and which files it read; `contractTexts`, `sourceStrings`, `fileText` and `yamlText` are its parts.

**Versions.** `CONTRACT_VERSION` is 1, the contract as first published (every read naming its `account` included). An addition a backend may ignore (a new optional input or output field, a new operation) keeps it; anything else raises it. The layer asks only backends that answer `<service>::watching::version` with its own version, on every call: one on an older version (or none) is reported as `backend_outdated`, one on a newer version as `layer_outdated` (a problem, or a `ServiceFailed` with that code for a call to one service), and neither is called, so a mismatch degrades to a named problem rather than a wrong answer or a change it misreads. A version is read once a minute at most, so for up to a minute after a backend is updated to another version the layer still calls it as before.

**Deadlines.** Each service gets `service_timeout_seconds` for its part of a call, asking its version included: asking the version may take at most a quarter of it, and the service's calls get whatever is left (all of it when its version was already known). In a call to several services each runs on its own deadline, so a slow one never shortens another's. An import gives each page the remainder left after the version, so an import of many pages takes longer than the setting in all. A version that does not come in time is `timed_out`, not outdated.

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
- A releases answer may carry `skipped`, the number of sources (channels, feeds) the service would not show and left out; above 0, the layer adds a `skipped` problem for that service.
- Any other failure, or a message that is not this JSON, reaches the caller as the service being `unavailable`.

## Permissions

Reads may be open to agents. Changing a list, progress or watched state changes the person's own things in the service (`onBehalf: "nobody_else"`, here and on every backend's `<service>::watching::…`): what a service shows the person's friends of them follows the person's own privacy setting there, which these calls do not send. The history is the person's own record too; forgetting a play in it asks the person itself (above). Agents should still ask before changing any of them. `watching::on-watch` and `watching::on-config-change` are denied: only the worker raises them.

## Observability

Each invocation is one wide event: the services asked, the problems by service and code, the play's id and what changed. What was watched stays out of the engine's traces (`III_DISABLE_TRACE_PAYLOADS`).
