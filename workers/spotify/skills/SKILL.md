---
name: spotify
description: >-
  Searches Spotify, reads and changes a person's library and playlists, says what they listen to, follows artists, and controls what plays on their Spotify Connect devices (play, pause, skip, seek, shuffle, repeat, volume, queue). Use it when a person asks for music, wants something saved or a playlist made or changed, or an automation needs to start or stop music on a speaker.
---

# spotify

This worker turns Spotify's Web API into functions. Each one acts as one Spotify account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several accounts and give each a name, such as `personal`. Every function takes that name as `account`, and uses the default account when it is left out.

It needs `connect` running on the same engine with Spotify's OAuth app set once by whoever runs the engine, and a connected account. Controlling playback needs Spotify Premium; reading and playlists do not.

## When to Use

- A person asks for a song, album or artist: `spotify::catalog::search`, then play or add its `uri`.
- A person wants a playlist made or changed: `spotify::playlists::create`, then `spotify::playlist-items::add`; read the order with `spotify::playlist-items::list` before `reorder`, and pass the `snapshot_id` from `spotify::playlists::get` so Spotify applies the move to that version.
- Music should start on a particular speaker: `spotify::devices::list` for its `id`, then `spotify::playback::play` with `device_id` and the album or playlist as `context_uri`. To start somewhere random in a playlist, read its `items_total` with `spotify::playlists::get` and pass a random `offset.position` (Spotify gives no count for some playlists).
- Something should pause, skip, shuffle, repeat or get louder: the matching `spotify::playback::*` function.
- A person likes what plays, or wants an album or podcast kept: `spotify::library::save` with its `uri`.
- A person wants music like what they already play: `spotify::top-artists::list`, `spotify::top-tracks::list` or `spotify::recently-played::list`, then a search.
- To know whether anything is playing, or whether a person paused or changed it: `spotify::playback::get`; `playback` is null when nothing plays or is paused anywhere.
- A link copied from Spotify's Share menu: pass it as it is wherever a URI is asked for.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- Playback commands return when Spotify took them, not when the device applied them, and Spotify does not promise to apply two commands in the order they were sent. Read `spotify::playback::get` after a change that matters.
- A command without `device_id` acts on the device that plays now. When nothing plays, Spotify refuses it with HTTP 404 "No active device found": pick a device from `spotify::devices::list`.
- Spotify lists only devices it can reach now, and never some models. It cannot group speakers: a group made in the speakers' own app shows as one device at most.
- Removing a playlist removes it from the person's library, as Delete does in Spotify's apps; others who follow it keep it. `spotify::playlists::remove` takes the person's own, which Spotify's website gives back for 90 days. Somebody else's fails with `AsksFirst`: `spotify::playlists::remove-followed` takes it, with its `name_now`, once the person approved it. For one that neither `spotify::playlists::get` nor `spotify::playlists::list` names, `name_now` is null.
- Search returns at most 10 per kind per page. Lists come in pages: pass `next_offset` back as `offset` until it is null.
- `spotify::playlists::set-access` asks the person about exactly that call, and fails with `NeedsPersonApproval` otherwise. It takes the name the playlist has now as `name_now` and who can open it now as `access_now`, which the person reads; `NotWhatWasApproved` means one of them does not hold, so read it again. `spotify::playlist-items::replace` and `spotify::library::remove` ask the same way. The other changes run without asking; `AsksFirst` from one of them means that nothing was changed: call the function in `function_id`, which asks.
- `OtherAccess` means the change went out and Spotify says the playlist is open to others than asked for, or did not say: with `made: true` it is new and exists, so never make it again; tell the person to set it in Spotify's app. After `spotify::playlists::set-access`, look at it and ask again.
- A change that fails with `ServiceUnavailable`, `UnexpectedAnswer`, or a `ServiceRefused` whose reason says so (a server error), may have happened: look with `spotify::playlists::list` or `spotify::playlists::get` before making it again, or there may be two playlists.
- `spotify::playlist-items::replace` swaps the whole playlist, once the person approved it. It takes the playlist's name, how many items it holds and its version now as `name_now`, `items_now` and `snapshot_id`, from `spotify::playlists::get`. It and `spotify::playlist-items::remove` cannot be undone here: for 30 days the person restores an earlier version from the playlist's History, in Spotify's app on a phone or tablet.
- Only the person's own playlists can be renamed, described, opened or closed.
- Reading the library, followed artists, recent and top music fails with `SignInRequired` for an account connected before those rights were asked for: its link gives them.
- `spotify::library::remove` loses when each thing was saved, for good, and so its place in Liked Songs; it runs once the person approved it. It takes `items`, each a `uri` with the name it has now as `name_now`.
- Spotify no longer offers apps like this one new releases, an artist's top tracks, other people's profiles, or a list of someone's playlists. The items of any playlist the person can open can be read, but not of one Spotify itself owns.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `spotify::catalog::search` — tracks, albums, artists or playlists matching a query. `left_out` counts withheld playlists. For each kind in `pages`, pass its `next_offset` as `offset` with just that kind in `types`. If it is null and `more` is true, narrow the search.
- `spotify::playlists::list` / `spotify::playlists::get` — the person's playlists; one playlist's details and how many items it holds.
- `spotify::playlists::create` / `spotify::playlists::remove` — make an empty, private playlist; remove one of the person's own from the library.
- `spotify::playlists::remove-followed` — remove somebody else's, or one Spotify does not name, from the library; asks the person.
- `spotify::playlists::update` — rename one of the person's own playlists or change its description; `before` has the old words, to undo it; an empty description cannot be given back.
- `spotify::playlists::set-access` — make a playlist private, public (anyone with the link, and search) or collaborative (everyone who can open it can change it); asks the person.
- `spotify::playlist-items::list` — a playlist's tracks and episodes, in order.
- `spotify::playlist-items::add` / `spotify::playlist-items::remove` — add items at a position or the end; remove every place an item appears.
- `spotify::playlist-items::reorder` / `spotify::playlist-items::replace` — move a run of items; set the whole list at once.
- `spotify::devices::list` — the Spotify Connect devices that can play now.
- `spotify::playback::get` — what plays, where, its progress, shuffle and repeat.
- `spotify::playback::play` / `spotify::playback::pause` — start an album, playlist, artist or list of tracks, or resume; pause.
- `spotify::playback::next` / `spotify::playback::previous` — skip forward or back.
- `spotify::playback::seek` — jump to a place in what plays.
- `spotify::playback::shuffle` / `spotify::playback::repeat` / `spotify::playback::volume` — shuffle on or off; repeat off, track or context; a device's volume.
- `spotify::playback::transfer` — move playback to another device.
- `spotify::queue::get` / `spotify::queue::add` — read the queue or add a track or episode. When `left_out` is positive, allow for gaps at `missing_positions` when reporting the order (0 is next).
- `spotify::library::save` / `spotify::library::remove` — save tracks, albums, shows or episodes, or take them out.
- `spotify::library::check` — which things are saved, and which artists are followed.
- `spotify::saved-tracks::list` / `spotify::saved-albums::list` / `spotify::saved-shows::list` / `spotify::saved-episodes::list` — what the person saved.
- `spotify::artists::follow` / `spotify::artists::unfollow` — follow an artist, or stop.
- `spotify::followed-artists::list` — the artists the person follows.
- `spotify::recently-played::list` — the tracks played last.
- `spotify::top-tracks::list` / `spotify::top-artists::list` — what the person plays most, over four weeks, six months or a year.
