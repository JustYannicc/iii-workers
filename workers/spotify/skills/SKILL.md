---
name: spotify
description: >-
  Searches Spotify, reads and changes a person's playlists, and controls what plays on their Spotify Connect devices (play, pause, skip, shuffle, repeat, volume, queue). Use it when a person asks for music, wants a playlist made or changed, or an automation needs to start or stop music on a speaker.
---

# spotify

This worker turns Spotify's Web API into functions. Each one acts as one Spotify account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several accounts and give each a name, such as `personal`. Every function takes that name as `account`, and uses the default account when it is left out.

It needs `signalbox-connect` running on the same engine with Spotify's OAuth app set once by whoever runs the engine, and a connected account. Controlling playback needs Spotify Premium; reading and playlists do not.

## When to Use

- A person asks for a song, album or artist: `spotify::catalog::search`, then play or add its `uri`.
- A person wants a playlist made or changed: `spotify::playlists::create`, then `spotify::playlist-items::add`; read the order with `spotify::playlist-items::list` before `reorder`, and pass the `snapshot_id` from `spotify::playlists::get` so Spotify applies the move to that version.
- Music should start on a particular speaker: `spotify::devices::list` for its `id`, then `spotify::playback::play` with `device_id` and the album or playlist as `context_uri`. To start somewhere random in a playlist, read its `items_total` with `spotify::playlists::get` and pass a random `offset.position` (Spotify gives no count for a playlist the person neither owns nor collaborates on).
- Something should pause, skip, shuffle, repeat or get louder: the matching `spotify::playback::*` function.
- To know whether anything is playing, or whether a person paused or changed it: `spotify::playback::get`; `playback` is null when nothing plays or is paused anywhere.
- A link copied from Spotify's Share menu: pass it as it is wherever a URI is asked for.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- Playback commands return when Spotify took them, not when the device applied them, and Spotify does not promise to apply two commands in the order they were sent. Read `spotify::playback::get` after a change that matters.
- A command without `device_id` acts on the device that plays now. When nothing plays, Spotify refuses it with HTTP 404 "No active device found": pick a device from `spotify::devices::list`.
- Spotify lists only devices it can reach now, and never some models. It cannot group speakers: a group made in the speakers' own app shows as one device at most.
- Removing a playlist removes it from the person's library, as Delete does in Spotify's apps; others who follow it keep it.
- Search returns at most 10 per kind per page. Lists come in pages: pass `next_offset` back as `offset` until it is null.
- It does not save tracks or albums to the library, follow artists, or read listening history.

## Functions

- `spotify::catalog::search` — tracks, albums, artists or playlists matching a query.
- `spotify::playlists::list` / `spotify::playlists::get` — the person's playlists; one playlist's details and how many items it holds.
- `spotify::playlists::create` / `spotify::playlists::remove` — make an empty playlist, private unless asked; remove one from the library.
- `spotify::playlist-items::list` — a playlist's tracks and episodes, in order.
- `spotify::playlist-items::add` / `spotify::playlist-items::remove` — add items at a position or the end; remove every place an item appears.
- `spotify::playlist-items::reorder` / `spotify::playlist-items::replace` — move a run of items; set the whole list at once.
- `spotify::devices::list` — the Spotify Connect devices that can play now.
- `spotify::playback::get` — what plays, where, its progress, shuffle and repeat.
- `spotify::playback::play` / `spotify::playback::pause` — start an album, playlist, artist or list of tracks, or resume; pause.
- `spotify::playback::next` / `spotify::playback::previous` — skip forward or back.
- `spotify::playback::shuffle` / `spotify::playback::repeat` / `spotify::playback::volume` — shuffle on or off; repeat off, track or context; a device's volume.
- `spotify::playback::transfer` — move playback to another device.
- `spotify::queue::get` / `spotify::queue::add` — what comes next; add a track or episode to it.
