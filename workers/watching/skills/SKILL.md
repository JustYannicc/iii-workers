---
name: watching
description: >-
  A person's watching across every service behind it in one shape: their lists such as Watch Later and watchlists, what they subscribe to, what is new since a moment, how far they got, and a watch history of their own kept in the engine. Use it to answer "what should I watch", "save this for later", "play this next", "what's new from what I follow", "what did I watch", to change a list or progress, or to build a viewer or scrobbler on top.
---

# watching

The watching layer gathers lists, subscriptions, progress and plays across the person's accounts on each watching service. Each service is a backend that serves `<service>::watching::…` functions; this layer finds them by id and asks them side by side. A call to several services answers what each gave and a `problems` entry for each that could not, so one service needing a sign-in never hides the rest.

It also keeps the person's watch history in the engine. Services record plays into it as they happen, `watching::history::import` reads a service's own history into it, and a person corrects or forgets plays here. Each change is raised at most once as `watching::on-watch`.

## When to Use

- "What's on my lists?" or "what was I watching?": `watching::lists::list`, then `watching::list-items::list` with the list's `service`, `account` and its `id` as `list`. A service may return lists from several accounts even when you named none.
- A `cut_short` problem means that service had more: pass the answer's `next_cursors` back as `cursors`; that call reads on from those sources only. Empty `next_cursors` mean that no service that answered has more: stop, and never pass them back. An entry with no `cut_short` is a source that did not answer this time: read on from it later or drop it, never in a tight loop. `accounts` asks several accounts of one service (`{"plex": ["home", "parents"]}`).
- "Anything new from what I follow?": `watching::releases::list` with `since`, newest first across services.
- "Who or what am I subscribed to?": `watching::subscriptions::list`.
- "Save this for later", "watch this next": `watching::later::save` with the whole item, `why` in the person's words, and `place` 1 to put it first in the queue. It works for a thing of any service.
- "What have I saved?": `watching::later::list`, every service's Watch Later and watchlists included, each thing once.
- "What should I watch now?": `watching::next::list`, with `most_seconds` for the time they have and `item_kinds`; choose from the facts it gives and say why.
- "Is it out?", "do I have it on Plex?", "did I ask for it?": `watching::availability::get` with the whole item. `release`, `here` and `requests` are three answers, so say them apart. When a `not_found` entry says `more: true`, there may be copies the search did not look at. Say that availability is unknown. Even a complete search can miss it: say where it was looked (`looked_in`), and that it may be there unmatched, more so when `looked_up` is false.
- They asked somebody for a film or show elsewhere: `watching::requests::record` with `where`, after it was really asked; it asks nobody itself.
- Put something on Watch Later or a watchlist in the service itself, or take it off: `watching::list-items::add` / `remove` with the list's `service`, `account` and its `id` as `list`.
- "Where was I?" or "mark it watched": `watching::progress::get` / `set`, `watching::watched::set` (these change the service itself). Say it is done only when `check.holds` is `yes`: `no` means the service has it otherwise, `unknown` that it could not be read back.
- "What did I watch last week?": `watching::history::list` with `since`, `until`, `service`, `finished`.
- A play is wrong (wrong film, not finished, never happened): `watching::history::correct` or `forget`, which asks the person.
- "I didn't mean to watch that": `watching::history::correct` with `intent: "incidental"`. Plays nobody has said it of are `watching::history::list` with `intent: "unknown"`; ask, never guess for the person.
- An audiobook or an article they finished elsewhere: `watching::history::record` with an item of kind `audiobook` or `article`.
- Moving from another tracker: `watching::archives::import` takes its plays, ratings and lists under an archive's name; `dry_run` first, and compare the counts. The same call again adds nothing.
- An import was a mistake: `watching::archives::remove` is closed to agents, so tell the person to run `node --env-file=../../.env archives/bring.ts undo-dry-run` in the worker's folder, then the same with `undo`. It takes out only what the import brought.
- A service was just connected: `watching::history::import` with its `service` to bring in its own history once. It stops after 1000 plays: while `next_cursor` is not null, call again with it as `cursor` and the same `service`, `account` and `since`, and say it is done only when it is null. Tell the person what `problems` names as missing.
- A `problems` entry or a failure carries `sign_in_url`: hand it to the person; only they can sign in.

## Boundaries

- Following podcast feeds is the `podcasts` worker's; its episodes are here as the service `podcasts`.
- Search of a catalogue is each service's own function (`plex::items::search`, …), not this layer.
- Video files, captions and transcripts are the `media` worker's; reading a link is `reader`'s.
- `watching::later::remove` takes a thing off here only: the service's own list keeps it. What the history has finished since it was saved leaves by itself. A `several_viewers` problem means the person should put their own viewer names into the setting `my_viewers`.
- `NotOffered` means the person can do this in the service's own app but the service's backend does not; its `route` says what it needs. `NotPossible` means the service itself does not do it. Retry neither.
- "It takes no field …" means the call had a field that function does not take, and nothing was changed: correct the name and call again.
- `NoProvider` means no worker for that service runs on this engine; `watching::services::list` says which do.
- `watching::watched::set` changes the service; the history here changes only through `record`, `import`, `correct` and `forget`. A corrected or forgotten play is never changed back by a service.
- The service `watching` in `watching::lists::list` is this layer itself: lists kept here, with items of any service. An item is taken off with `watching::list-items::remove`; `add` only puts back one the list held before: a new one goes on Later with `watching::later::save`. Where several items of the list share an id, both refuse with `NotOffered`: here, do call again, with the item's own `item_service` and `item_account` as the list gives them (no `item_account` for an item that has none); `not_found` then means the list holds no such item.
- A film or episode two places report at the same time is one play: an archive's copy stands hidden behind the service's.
- Item ids are each service's own and unique only within a service and account: pass them back as given, with their `service` and `account`.
- `backend_outdated` means that service's worker speaks an older version of this layer's contract and needs updating; `layer_outdated` means it speaks a newer one and the watching worker needs updating. Neither is worth retrying.

## Functions

- `watching::services::list` — the watching services on this engine and what each can do through this layer.
- `watching::lists::list` — the person's lists on every service: watch later, watchlists, playlists, On Deck.
- `watching::list-items::list` — the items on one list, in its order.
- `watching::list-items::add` — put an item on one of the person's lists in the service.
- `watching::list-items::remove` — take an item off one of the person's lists in the service.
- `watching::subscriptions::list` — channels, streamers, creators and memberships across services.
- `watching::releases::list` — what came out since a moment from everything followed, newest first. Check `problems` for skipped sources and missing releases even on the last page.
- `watching::progress::get` — how far the person got in items, as the service keeps it.
- `watching::progress::set` — set where the person stands in an item, in the service.
- `watching::watched::set` — mark an item watched or not in the service.
- `watching::history::record` — keep a play in the watch history, or move one on; services call it.
- `watching::history::list` — the watch history, newest first, by service, item, viewer, time, finished and intent.
- `watching::history::get` — one play from the watch history.
- `watching::history::correct` — change a play's times, position, finished state, item, how it began, whether it was meant, or a note.
- `watching::history::forget` — take a play out of the history for good, with `title_now` and `started_at_now` from `watching::history::get`; runs only on the person's approval of exactly that call.
- `watching::history::import` — read a service's own history into the watch history without doubling plays.
- `watching::archives::import` — bring another tracker's plays, ratings and lists in, once, or count what that would do.
- `watching::archives::list` — the archives brought in, and how much each holds.
- `watching::archives::remove` — delete exactly what an archive brought; a person's, never an agent's.
- `watching::ratings::list` — the person's own ratings kept here, 0 to 10. Pass `next_offset` as `offset` for the next page, stopping at null.
- `watching::later::save` — keep a thing of any service for later, with why and a place in the queue.
- `watching::later::remove` — take a thing off Later and the queue.
- `watching::later::list` — everything that waits, across every service, each thing once.
- `watching::next::list` — a few things to play next, with what is known for choosing.
- `watching::availability::get` — whether a thing is out, which services have it, and where it was asked for.
- `watching::requests::record` — write down that a thing was asked for somewhere.
- `watching::requests::withdraw` — mark such a request as withdrawn; the line stays.
- `watching::requests::list` — what was asked for and where, newest first.
- `watching::on-watch` — the event raised at most once for each change to the history; observe it, never call it.

## Observing events

`watching::on-watch` is raised at most once for each change to the history (read `watching::history::list` for the full record): `change` is `started`, `progress`, `finished`, `corrected` or `forgotten`, and `event` is the play as kept. Observe it to build on plays as they happen: a scrobbler to another site, a "continue watching" row, a note in a diary when something is finished. Filter on `input.change` to see only what matters.

```ts
import { Effect } from "effect";
import { observe } from "iii-effect";

// onFinished is your own contract (myapp::on-finished, input WatchChange from
// watching/contracts); it receives { change, event } for every finished play.
export const followFinished = Effect.gen(function* () {
  yield* observe(
    {
      filters: { "input.change": { $eq: "finished" } },
      function_id: "watching::on-watch",
    },
    onFinished
  );
});
```
