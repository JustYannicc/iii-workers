---
name: plex
description: >-
  A person's Plex account and the Plex server it uses (their own, or one shared with them): what plays on it now, its libraries and search, and the plays it follows into the person's watch history as they happen. Use it for Plex-only things (who is watching what right now, a library's unwatched films, a show's episodes); for lists, progress, watched state and history across services use the watching worker, which reaches Plex too.
---

# plex

This worker reaches the person's Plex account at plex.tv, where the watchlist lives, and one of the Plex servers the account reaches: the person's own, or one shared with them (the `server` setting chooses; `plex::servers::list` shows them). It acts as the account the person signed in to through `connect`; it holds no token itself.

It is a backend of the `watching` layer, so On Deck, the watchlist, playlists, what was added, progress, watched state and the server's history are reached through `watching::…` with `service: "plex"`. What only Plex has is here: what plays now, libraries, items and search. It also follows plays on the server (every `poll_seconds` while a Plex account is connected, and at once when the server's webhook calls) and records them in the watch history, raising `plex::on-play` for each start, pause and stop.

## When to Use

- Which Plex server is in use, or why a call says there is none or several: `plex::servers::list`.
- "What's playing on the TV?", "is anyone watching Plex?": `plex::sessions::list`.
- "What films haven't I seen?": `plex::libraries::list`, then `plex::library-items::list` with `unwatched: true`.
- A show's seasons or a season's episodes, or where the person stands in one item: `plex::items::get`.
- When `watching::availability::get` reports `more: true` for Plex, there may be copies the search did not look at and availability is unknown.
- Find something on the server by title: `plex::items::search`, then use its `id` with `watching::…` and `service: "plex"`.
- "Pause the film" or "skip ahead": `plex::players::list` for the player's `id`, then `plex::playback::control` or `plex::playback::seek`.
- On Deck, the watchlist, playlists, progress, watched: `watching::list-items::list` and friends with `service: "plex"` (lists `on-deck`, `watchlist`, `playlist:<id>`).
- A play just ended and the history should have it now: `plex::plays::check`.
- A failure carries `sign_in_url`: hand it to the person.

## Boundaries

- It follows only the users in its `users` setting (the server's owner unless set); other people's plays on the server are not recorded.
- Plex has no subscriptions and fills On Deck by itself; both answer `NotPossible`.
- On a server shared with the account, Plex keeps some things for the server's owner (everyone's plays now, everyone's history, changing libraries): those calls refuse with a reason saying so, and `plex::on-play` is not raised there. Do not retry them. Plays there are followed from the account's own watch history at plex.tv, finished ones only, and `watching::history::import` with `service: "plex"` reads that history further back (it holds plays on every server: give a `since` after any followed on a server of the person's own, or those are kept twice), while Plex's **Sync My Watch State and Ratings** is on; `plex::servers::list` (`watch_history`) says when it is off.
- Item ids are the server's (digits); watchlist items have plex.tv's 24-character ids. Pass them back as given.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `plex::servers::list` — the servers the account reaches, whether it owns each, and which one the worker uses.
- `plex::sessions::list` — what plays on the server now: who, on which device, how far, playing or paused.
- `plex::libraries::list` — the server's libraries.
- `plex::library-items::list` — one library's items, a page at a time, optionally only unwatched.
- `plex::items::get` — one item and where the person stands. Pass `next_children_cursor` as `children_cursor` with the same id for more seasons or episodes.
- `plex::items::search` — films, shows and episodes on the server by title. When `more` is true, the combined matches exceeded the limit, or a group was cut or filled it. Narrow the search or raise the limit.
- `plex::plays::check` — look at the server now: record plays in the watch history and raise `plex::on-play`.
- `plex::on-play` — raised when a followed play starts, pauses, resumes or stops; observe it, never call it.
- `plex::items::rate` — rate an item 0 to 10 (half stars), named by `title`; null clears it. Runs only on the person's approval of exactly that call; `NotThatItem` when the title is not the item's.
- `plex::playlists::create` / `plex::playlists::rename` — make or retitle a video playlist.
- `plex::playlists::delete` — delete a playlist for good, named by `name_now` (from `watching::lists::list`). Runs only on the person's approval of exactly that call; `NotThatPlaylist` when it is called otherwise.
- `plex::collections::list` / `plex::collection-items::list` — a library's collections and what one holds. For more collection items, pass `next_cursor` as `cursor`.
- `plex::collection-items::add` / `plex::collection-items::remove` — put an item into a collection or take it out.
- `plex::players::list` — the players the server can reach now, for playback.
- `plex::playback::control` — pause, play, stop or skip on a player.
- `plex::playback::seek` — move what a player plays to a position.
- `plex::playback::cast` — start an item on a player; refuses with `NotOffered`.
- `plex::recordings::list` — what the server's DVR is set to record.
- `plex::live-tv::guide` / `plex::recordings::schedule` — live TV and recording; refuse with `NotOffered`.
- `plex::items::download` — an item's file for offline viewing; refuses with `NotOffered`.
- `plex::libraries::share` — share libraries with another Plex user; refuses with `NotOffered`.

## Observing events

`plex::on-play` carries `state` (`playing`, `paused`, `buffering`, `stopped`), the `item`, `device`, `user`, `position_seconds` and the server's `session` id. Observe it to react to watching as it happens: dim the lights when a film starts, note where a show was left. For what was watched, observe `watching::on-watch` instead: it is raised at most once per change to the history, from every service, and the history itself is what `watching::history::list` reads back.

```ts
import { Effect } from "effect";
import { observe } from "iii-effect";

// onPlay is your own contract (myapp::on-plex-play, input PlayEvent from plex/contracts).
export const watchPlays = Effect.gen(function* () {
  yield* observe(
    {
      filters: { "input.state": { $eq: "playing" } },
      function_id: "plex::on-play",
    },
    onPlay
  );
});
```
