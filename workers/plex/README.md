# plex

A person's Plex account, and the Plex servers it reaches (their own, or one shared with them), as functions: On Deck, the watchlist and playlists, what was added, progress and watched state, the server's play history, what plays now, libraries and search. It is a backend of [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching), so a viewer over every service reads Plex through `watching::…` too. It also follows plays on the server into the person's watch history, the job a scrobbler does: what plays now is recorded with its position, what the server says was finished is recorded as finished, and each start, pause and stop is raised as `plex::on-play`.

The worker holds no token. The person signs in to their Plex account once, through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), which keeps the token; plex.tv lists the servers the account reaches, and connect sends each request to the chosen one with that server's own token (connect's discovered origins), so neither token reaches the worker.

## Install

```sh
iii call compose::add worker=plex worker=watching worker=connect
```

## Quickstart

With the Plex account signed in (below):

```sh
iii call plex::servers::list
# { "servers": [ { "id": "…", "name": "Home", "owned": true, "chosen": true } ] }

iii call watching::list-items::list service=plex list=on-deck
# { "entries": [ { "item": { "title": "…", "show": { "title": "…", "season": 2, "episode": 3 }, "url": "https://app.plex.tv/…" } } ], "next_cursor": null }

iii call plex::sessions::list
# { "sessions": [ { "user": "…", "device": "Living Room TV", "state": "playing", "position_seconds": 754, "item": { … } } ] }

iii call watching::history::import service=plex
# { "read": 812, "recorded": 812, "updated": 0, "forgotten": 0 }
```

## Configuration

**Signing in.** On the Connections page in iii's console, **Connect Plex** shows a code on the row and a button to plex.tv, as Plex's own apps do: sign in there and allow it, and the row finishes by itself. No server address and no token is given anywhere. The sign-in covers plex.tv (the account and its servers), Plex's Discover (the watchlist), its metadata and its community service, each token going only to its own origin.

**Servers.** plex.tv lists the servers the account reaches: its own, and those shared with it. `plex::servers::list` shows them and which one the worker uses (the `server` setting). Connect sends to a server only at an address plex.tv gives for it, over HTTPS on its own `plex.direct` certificate, never to a loopback, link-local or tailnet address, and to a home-network address only for a server the account owns; its connect README section "Origins an account discovers" lists every bound.

**A server shared with the account.** Its owner decides what a shared account may do there. What Plex keeps for the owner, such as everyone's plays now, everyone's play history or changing its libraries, is refused with a reason that says so ("… is shared with this Plex account, and Plex lets only the server's owner do this."). Following plays as they happen needs the server's own sessions, so on a shared server `plex::on-play` is not raised.

**Plays on a shared server.** The person's plays there are followed from the account's own watch history at plex.tv (Discover's "My Watch History"), every `poll_seconds`, finished plays only, kept in the watch history as imported plays under plex.tv's own id for each entry. `watching::history::import` with `service=plex` reads the same history further back, from `since`, and doubles nothing the follower kept from it. That history holds the account's plays on every server: where plays on a server of the person's own were followed before, give a `since` after those, since the two know an item by different ids. Plex keeps that history only while **Sync My Watch State and Ratings** is on in Plex's settings: while it is off, a look refuses with a reason saying to turn it on, and `plex::servers::list` says so in `watch_history.note`, as the Connections page shows it. plex.tv's watch history is read through the query Plex's own web app sends (`GetWatchHistoryHub` at community.plex.tv), which Plex does not document: every query the worker sends it is in `src/account-history.ts`, and an answer of another shape fails naming the query, said once while it lasts, never taken as an empty history. When plex.tv asks to wait, the look waits. The history query sends the account's token to community.plex.tv, and the account's id at plex.tv; nothing else of the person's.

**A stand-in for plex.tv**, to try the sign-in and the servers without a Plex account: run `node tests/plex-tv-stand-in.ts <port>` and start the worker with `PLEX_TV_STAND_IN=http://127.0.0.1:<port>` in its environment. Every Plex origin is then that address, so connect's page shows the stand-in's code, `curl -X POST http://127.0.0.1:<port>/confirm` allows it, and plex.tv's list names a server the account owns and one shared with it, whose plays come from one film in the account's watch history. Only an `http://127.0.0.1:<port>` address is taken; anything else leaves Plex's own origins.

**Settings**, entry `default-plex` in the default Compose namespace (`plex` when started directly), changed with `configuration::set` while the worker runs:

| Setting | Default | What it does |
| --- | --- | --- |
| `server` | `""` | Which server the worker uses, by name or id (`plex::servers::list`); empty for the only one, or the one the account owns when it reaches several |
| `poll_seconds` | `30` | How often the server is asked what plays now and what finished, while a Plex account is connected in connect; `0` stops these looks, and a webhook (below) still makes one. Without one nothing is asked and nothing is logged: the worker hears of a new one from connect's `connect::accounts::on-changed`. A server that does not answer is asked half as often after each miss, down to once every 30 minutes; a warning says when it starts failing (or fails otherwise) and one info line when it answers again |
| `users` | `[]` | Whose plays are followed, by Plex user id or name (names are looked up in the server's accounts); empty for the server's owner only. A name has to match exactly, and one the server does not know is passed over. On a server shared with the account this is not used: only the account's own plays are followed. Each user's plays stay apart in the history (`viewer` is the server's id and the user's) |
| `account` | `""` | Which connected Plex account is followed; empty for the default |
| `catch_up_hours` | `24` | At start, how far back the server's history is read, for plays made while the worker was away; one look reads at most 5000 plays, and `watching::history::import` reads more |

**The webhook** (optional, needs Plex Pass): in Plex's settings under Webhooks, add `<the engine's http address>/plex/webhook`. Each event makes the worker look at once instead of at the next poll. What the webhook says is not trusted: the worker asks the server, so a forged one records nothing. Looks never overlap: a webhook that arrives while one runs joins it, and one more look follows, so a burst of webhooks, forged or not, costs at most two.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing. What the functions behind the watching layer take is that layer's to say.

Every function takes `account`, the name of a linked Plex account, and uses the default without it.

| Function | Does |
| --- | --- |
| `plex::servers::list` | The servers the account reaches, whether it owns each, and which one the worker uses |
| `plex::sessions::list` | What plays on the server now: who, where, how far, playing or paused |
| `plex::libraries::list` | The server's libraries |
| `plex::library-items::list` | One library's items, a page at a time, optionally only unwatched |
| `plex::items::get` | One item, with a show's or season's children and where the person stands |
| `plex::items::search` | Films, shows and episodes on the server by title |
| `plex::plays::check` | Look at the server now: record plays in the watch history, raise `plex::on-play`. Plays the history could not take are read again at the next look |
| `plex::on-play` | The event for a followed play starting, pausing, resuming or stopping |
| `plex::items::rate` | Rate an item 0 to 10 (half stars), or clear its rating, named by its `title`; runs only on the person's approval of exactly that call |
| `plex::playlists::create`, `plex::playlists::rename` | Make and retitle video playlists; their items go through `watching::list-items::*` |
| `plex::playlists::delete` | Delete a playlist for good, also for anyone it is shared with, named by `name_now`; runs only on the person's approval of exactly that call |
| `plex::collections::list`, `plex::collection-items::list` | A library's collections, and what one holds |
| `plex::collection-items::add`, `plex::collection-items::remove` | Put an item into a collection, or take it out |
| `plex::players::list` | The players the server can reach and control now |
| `plex::playback::control`, `plex::playback::seek` | Pause, resume, stop or skip what a player plays; move it to a position |
| `plex::playback::cast` | Start an item from the server on a player; refuses with `NotOffered`: a player fetches with a token this worker never holds |
| `plex::recordings::list` | What the server's DVR is set to record |
| `plex::recordings::schedule`, `plex::live-tv::guide` | The live TV guide and scheduling a recording; refuse with `NotOffered` |
| `plex::items::download` | Download an item's file; refuses with `NotOffered`: connect does not stream a download into storage |
| `plex::libraries::share` | Share libraries with another Plex user; refuses with `NotOffered`: connect does not reach plex.tv's sharing API |

Behind `watching` (internal, called through the layer as `plex::watching::…`): `lists::list` (On Deck, Watchlist, video playlists), `list-items::list`, `list-items::add` (watchlist, playlists), `list-items::remove` (watchlist, playlists, On Deck), `releases::list` (recently added since), `progress::get`, `progress::set`, `watched::set`, `history::list` (the server's finished plays, or on a server shared with the account the account's own), `items::find` (whether the server has a film, show or episode another service or a catalogue names: by Plex's own id on the whole server in use, else by searching the title and comparing the ids of IMDb, TMDB or TVDB; a film the server matched to no catalogue is not found). `subscriptions::list` fails with `NotPossible`: Plex follows nothing.

## What a person can do in Plex, and how it is reached here

| In Plex's own apps | Through the API | Needs another route | Not possible |
| --- | --- | --- | --- |
| See On Deck / Continue Watching; remove from it | `watching::list-items::list/remove` `list=on-deck` |  |  |
| See, add to, remove from the watchlist | `watching::list-items::*` `list=watchlist` |  |  |
| See a playlist; add to it, take from it | `watching::list-items::*` `list=playlist:<id>` |  |  |
| Make, rename, delete a playlist | `plex::playlists::create/rename/delete` |  |  |
| Collections: see them, see one, add, take out | `plex::collections::list`, `plex::collection-items::*` |  |  |
| See what was added recently | `watching::releases::list` |  |  |
| Mark watched or unwatched | `watching::watched::set` |  |  |
| Set or read where one stands | `watching::progress::set/get` |  |  |
| Rate an item | `plex::items::rate` |  |  |
| See the watch history (the server's, or on a shared server the account's own) | `watching::history::import` |  |  |
| See what plays now; follow plays as they happen | `plex::sessions::list`, `plex::plays::check`, `plex::on-play` |  |  |
| Control a player: pause, resume, stop, skip, seek | `plex::players::list`, `plex::playback::control`, `plex::playback::seek` |  |  |
| Browse libraries, open an item, a show's seasons and episodes | `plex::libraries::list`, `plex::library-items::list`, `plex::items::get` |  |  |
| Search the server | `plex::items::search` |  |  |
| See what the DVR will record | `plex::recordings::list` |  |  |
| Live TV guide; schedule a recording | `plex::live-tv::guide`, `plex::recordings::schedule`: the server's live TV endpoints, which this worker does not call (both refuse with `NotOffered`) |  |  |
| Play an item on a player (cast) |  | `plex::playback::cast`: connect filling in the token a player fetches with |  |
| Download for offline viewing |  | `plex::items::download`: connect streaming a file into storage |  |
| Share libraries with someone |  | `plex::libraries::share`: plex.tv's sharing API through connect |  |
| Put something On Deck by hand |  |  | Plex fills it itself (`NotPossible`) |
| Follow a channel or creator |  |  | Plex has no subscriptions (`NotPossible`) |

Through the API: 16, of which the live TV row refuses with `NotOffered`. Needs another route: 3. Not possible: 2.

Two events: `plex::on-play` here, and `watching::on-watch`, raised at most once for each change the followed plays make to the watch history. Both are signals of the moment, not content events (see what [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service) says of events): `plex::on-play` is raised when a look at the server (every `poll_seconds` while a server account is connected, or the webhook) sees a followed play start, change state or end, even when recording it in the history failed; a change between two looks is not seen, and a raise that fails is logged, not repeated. What it has seen is kept in memory, so after a restart plays still running are raised again and plays that ended meanwhile raise no `stopped`. The plays, not their pauses, are kept in the watch history.

## Failures

Plex's own functions fail with connect's: `AccountNotFound` and `SignInRequired` (a person opens the `sign_in_url`), `ServiceUnavailable`, `ServiceRefused`, `UnexpectedAnswer`. Behind `watching` the same reach the caller as `ServiceFailed` with a `code`, and what Plex itself does not do as `NotPossible`.

## Permissions

Reads are open to agents. Every write says in whose name it acts (`onBehalf`):

- **`plex::items::rate` sends:** a rating is an opinion shown to others in the person's name, so it runs only on the person's approval of exactly that call, once (package `person-approval`). It names the item by `title` and either `year` (a film, a show, a season) or `show`, `season` and `episode` (an episode), never both, checks that every one of them is the item's before rating (`NotThatItem` otherwise), and goes in the deployment's approval-gate `always_ask`. Its describe line is `plex::items::rate::describe`.
- **`plex::playlists::delete` sends too:** Plex lets a playlist be shared with others, does not tell this worker whether one is, and names no way to bring it back, so deleting one may take it from them for good. It asks the same way, names the playlist by `name_now`, checks that name first (`NotThatPlaylist` otherwise), and goes in `always_ask`. Its describe line is `plex::playlists::delete::describe`.
- **`plex::libraries::share` sends** and refuses with `NotOffered` before anything is asked of the person; it goes in `always_ask` too.
- **The rest change only the person's own things** (`nobody_else`): lists and the watchlist, making and renaming playlists, collections, progress and watched state, their own players, the DVR schedule and the watch history. What Plex shows the person's friends of their watchlist, ratings or history follows the person's own privacy setting at Plex, which these calls do not send. They are still left out of the rules above, so an agent asks before it changes them.

Nothing here spends money. The webhook and the settings hook are denied. `plex::on-play` is private: only the worker raises it, and a chat may observe it.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Where the server and plex.tv are, for connect |
| `src/plex.ts` | Plex's answers, and turning them into the watching layer's shapes |
| `src/contracts.ts` | Plex's own functions and events |
| `src/functions.ts` | What plays now, libraries, items, search |
| `src/watching.ts` | The functions behind `watching` |
| `src/follow.ts` | Following plays into the watch history; the webhook; the poll |
| `src/library.contracts.ts`, `src/library.ts` | Rating, playlists, collections |
| `src/playback.contracts.ts`, `src/playback.ts` | Players, playback, recordings, and the functions that refuse |
| `tests/` | All of it against stand-ins for connect, the server and the history |
