# spotify

Spotify search, library, playlists, listening and playback control as functions on the engine, for any Spotify account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

The worker holds no token and has no settings. It tells connect how Spotify signs people in and where its Web API is, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=spotify worker=connect
```

## Quickstart

With an account connected (below):

```sh
iii call spotify::catalog::search query='artist:Radiohead karma police'
# { "tracks": [ { "name": "Karma Police", "uri": "spotify:track:…", "artists": [ … ], "duration_ms": … } ] }

iii call spotify::devices::list
# { "devices": [ { "id": "…", "name": "…", "type": "Computer", "is_active": true, … } ] }
```

## Configuration

No settings: Spotify accounts are connected through `connect`.

Spotify lets no app register itself, so whoever runs the engine creates one Spotify app once; after that a person connects with one click.

1. At https://developer.spotify.com/dashboard, create an app with the **Web API**, and add `<public_url>/connect/callback` as a redirect URI. `connect::clients::list` shows the exact address. Spotify matches it exactly and accepts only HTTPS, or a loopback address such as `http://127.0.0.1:3111`.
2. On Spotify's [Personal tier](https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers), the app owner needs Spotify Premium and has access automatically. In [User Management](https://developer.spotify.com/personal/documentation/web-api/concepts/user-management), add up to five other users by full name and exact Spotify email address. This limit applies to the Spotify app. Connect keeps a separate name for each account.
3. On the Connections page in iii's console, **Set up the app**, give the app's client ID and paste its secret: the console keeps the secret in the secret store with connect as its only reader (`connect::clients::set` is the page's alone).

4. The person opens the Connections page in iii's console and presses **Connect Spotify**, or follows the link `connect::accounts::sign-in` returns.

The sign-in asks for everything Spotify gives a personal app over its Web API: `user-read-private` (who signed in), `playlist-read-private`, `playlist-read-collaborative`, `playlist-modify-public`, `playlist-modify-private`, `ugc-image-upload` (a playlist's cover), `user-library-read`, `user-library-modify`, `user-follow-read`, `user-follow-modify`, `user-top-read`, `user-read-recently-played`, `user-read-playback-position`, `user-read-playback-state`, `user-read-currently-playing` and `user-modify-playback-state`. An account connected before a scope was added keeps the rights it had until it signs in again. Spotify ends every sign-in [six months](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens) after the person allowed it, however often it was used.

## Functions

Every function takes `account`, the name of a connected Spotify account, and uses the default account without it. Wherever a function asks for a URI, the `open.spotify.com` link of the same thing works too.

| Function | Does | Changes something |
| --- | --- | --- |
| `spotify::catalog::search` | Tracks, albums, artists or playlists matching a query; at most 10 of each per page |  |
| `spotify::playlists::list` | The playlists in the account's library; `left_out` counts those Spotify leaves empty |  |
| `spotify::playlists::get` | One playlist's details, its version (`snapshot_id`) and how many items it holds |  |
| `spotify::playlists::create` | An empty, private playlist; one Spotify makes public all the same is closed again | yes |
| `spotify::playlists::update` | Renames one of the person's own playlists or changes its description; answers with the words it replaced (`before`) | yes |
| `spotify::playlists::set-access` | Makes a playlist private (only the person and people they invite can open it), public (anyone with the link can open it, search finds it, and it may show on the person's profile) or collaborative (private, and everyone who can open it can change it) | **asks** |
| `spotify::playlists::remove` | Removes one of the person's own playlists from the library (Spotify's Delete); Spotify [gives it back](https://support.spotify.com/us/article/save-recover-playlists/) for 90 days | yes |
| `spotify::playlists::remove-followed` | Removes somebody else's playlist from the library | **asks** |
| `spotify::playlist-items::list` | A playlist's tracks and episodes, in order |  |
| `spotify::playlist-items::add` | Adds up to 100 items at a position or at the end | yes |
| `spotify::playlist-items::reorder` | Moves a run of items | yes |
| `spotify::playlist-items::replace` | Sets all of a playlist's items at once (**asks**) | yes |
| `spotify::playlist-items::remove` | Removes every place each item appears | yes |
| `spotify::devices::list` | The Spotify Connect devices that can play now |  |
| `spotify::playback::get` | What plays, where, progress, shuffle and repeat; `null` when nothing does |  |
| `spotify::playback::play` | Starts an album, playlist, artist or list of tracks, or resumes | yes |
| `spotify::playback::pause`, `next`, `previous` | Pause, skip forward, skip back | yes |
| `spotify::playback::shuffle`, `repeat`, `volume` | Shuffle on or off; repeat `off`, `track` or `context`; volume 0 to 100 | yes |
| `spotify::playback::seek` | Jumps to a place in what plays | yes |
| `spotify::playback::transfer` | Moves playback to another device | yes |
| `spotify::queue::get` | What plays now and what comes next |  |
| `spotify::queue::add` | Adds a track or episode to the queue | yes |
| `spotify::library::save` | Saves up to 40 tracks, albums, shows or episodes | yes |
| `spotify::library::remove` | Takes up to 40 of them out, each with its name; when they were saved is lost (**asks**) | yes |
| `spotify::library::check` | Which of up to 40 things are saved, and which artists are followed |  |
| `spotify::saved-tracks::list` | The saved tracks (Liked Songs) |  |
| `spotify::saved-albums::list`, `spotify::saved-shows::list`, `spotify::saved-episodes::list` | The saved albums, shows and episodes |  |
| `spotify::artists::follow`, `spotify::artists::unfollow` | Follows an artist, or stops | yes |
| `spotify::followed-artists::list` | The artists the account follows |  |
| `spotify::recently-played::list` | The tracks played last |  |
| `spotify::top-tracks::list`, `spotify::top-artists::list` | What the account plays most, over four weeks, six months or a year |  |

Functions that change nothing are marked `readOnly` in their contracts.

Letting others into a playlist shows them what they could not see before, and shutting them out takes it from them, so `spotify::playlists::set-access`, marked **asks**, is a send (`onBehalf: "sends"`) in both directions: it runs only after the person approves exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and otherwise fails with `NeedsPersonApproval` and changes nothing. It carries the playlist's name and who can open it as they are now (`name_now`, `access_now`), which the person reads and the worker checks against Spotify before it changes anything. Put it in approval-gate's `always_ask`.

Three more reach nobody else but are deletions for good (`onBehalf: "deletes_for_good"`), so they ask the same way, and check the words the person read against Spotify before they change anything. Put them in `always_ask` too:

- `spotify::playlist-items::replace` swaps a whole playlist, which always asks, though Spotify keeps the old one for 30 days. It takes the playlist's name, how many items it holds and its version now (`name_now`, `items_now`, `snapshot_id`).
- `spotify::library::remove` loses when each thing was saved: Spotify's one path for saving [takes no date](https://developer.spotify.com/personal/documentation/web-api/references/changes/february-2026) since February 2026. It takes each thing's name (`name_now`), and reads them all first, several of a kind in one request (albums 20 at a time), which Spotify [gave back in December 2026](https://developer.spotify.com/personal/documentation/web-api/references/changes/december-2026). When its answer is lost, look with `spotify::library::check` what is still saved.
- `spotify::playlists::remove-followed` takes a playlist of somebody else's out of the library. Spotify's page on getting playlists back speaks of the person's own, and one that is private may not open for them again. It takes the playlist's name (`name_now`). A playlist Spotify does not let apps read, such as most it makes itself, is looked for in the person's own list, which may still name it. When that does not either, the call takes `name_now: null`, and the person reads its address, so they can open it and see. When Spotify names it by the time they approved, nothing is removed.

Every other change runs without asking. Most can be taken back here; what `spotify::playlist-items::remove` takes out and what `spotify::playlists::remove` removes only the person brings back, from Spotify's own history or on its website. An update hands the old name or description back as `before`; a description that was empty cannot be given back, since Spotify takes no empty one, so a first description can only be removed in Spotify's app. What was in a playlist before a change of its items is not kept here: Spotify keeps a [30-day history](https://support.spotify.com/us/article/save-recover-playlists/) of each playlist the person made or is a collaborator on, and restores an earlier version from **History** in its app on a phone or tablet. `spotify::playlists::create` and `spotify::playlists::update` fail with `AsksFirst`, naming `spotify::playlists::set-access`, before anything is sent: the first when it is given `public: true` or `collaborative: true`, the second when it is given either at all. `spotify::playlists::remove` looks whose the playlist is, and fails the same way for somebody else's and for one Spotify does not name, naming `spotify::playlists::remove-followed`.

Others report playlists that Spotify says are public when they are read later, though they were [asked for as private](https://github.com/magpern/classbeat/issues/1155). So `spotify::playlists::create` reads the new playlist again, and closes it unless both Spotify's answer to making it and that look say it is private; `spotify::playlists::set-access` reads the playlist again too. Both fail with `OtherAccess` when it is not what was asked for or Spotify does not say. Spotify refuses to make a public playlist collaborative, or a collaborative one public, so `spotify::playlists::set-access` makes such a one private first.

Reading the library, the artists followed, what was played last and what is played most, and `spotify::library::check`, need rights connect has asked Spotify for only since this worker had them: for an account connected before, they fail with `SignInRequired` and its link before Spotify is asked.

In February 2026 Spotify took several endpoints away from personal apps ([its changelog](https://developer.spotify.com/personal/documentation/web-api/references/changes/february-2026)). Saving, removing and following all go through `PUT` and `DELETE /me/library` since then. New releases, an artist's top tracks, browse categories, other people's profiles and the lists of their playlists are gone, so nothing here offers them. The items of any playlist the person can open can be read, as Spotify [corrected in December 2026](https://developer.spotify.com/personal/documentation/web-api/references/changes/december-2026), except those of playlists Spotify itself owns. Following a person or a playlist, saved audiobooks and a playlist's cover image are still there and not offered yet.

Playback commands answer `{ "accepted": true }` once Spotify took them. Spotify applies them on the device a moment later and does not promise to apply two in the order they were sent, so read `spotify::playback::get` when the result matters. They need Spotify Premium.

```sh
pnpm --filter connect dev
pnpm --filter spotify dev
pnpm call spotify::catalog::search '{"query":"artist:Radiohead karma police"}'
pnpm call spotify::devices::list
```

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Spotify account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked or has lapsed, or does not have a right this needs | A person signs in again at its `sign_in_url` |
| `ServiceUnavailable` | Spotify or connect could not be reached, or its answer was lost | For a change, look first, with `spotify::playlists::list` for a new playlist or `spotify::playlists::get`: it may have happened, and with `spotify::library::check` after `spotify::library::remove`. Then try again |
| `ServiceRefused` | Spotify answered with an error. 404 "No active device found": nothing plays and no `device_id` was given. 403: playback control needs Premium, or the Personal app's owner hasn't added the user in **User Management**. Spotify can allow sign-in and still refuse API calls | Read its `reason` |
| `NeedsPersonApproval` | A function that asks was called without the person's approval of exactly that call; nothing was sent | Ask again in a way the person can approve |
| `AsksFirst` | Another function does it, since the call would change who can open or change the playlist (`reason` `access`) or remove somebody else's (`not_theirs`) or one Spotify does not name (`not_named`); nothing was changed | Call the function in `function_id`, which asks the person |
| `OtherAccess` | The change was sent, and Spotify says the playlist is open to others than asked for (`access`), or did not say. With `made: true` the playlist is new and exists | With `made: true`, never make it again: the person sets it in Spotify's app. After `spotify::playlists::set-access`, look with `spotify::playlists::get` and ask again |
| `NotWhatWasApproved` | The id names another playlist than the call says, or it holds other items or is open to others than it says, it belongs to somebody else than the function is for, or something to take out of the library is called otherwise or is gone at Spotify; nothing was changed | Read it again and ask with what it is now |
| `UnexpectedAnswer` | Spotify answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Permissions

Reads may run without approval ([`iii-permissions.yaml`](iii-permissions.yaml)). The functions marked **asks** refuse without the person's approval of exactly that call. No other write asks by itself: whether an agent's call of one waits is the deployment's gate to say. A playlist change acts in the person's name where others may see it, and a playback command makes or stops sound in a room someone may be in.

## What proves it

- `pnpm --filter spotify test`: every function against a stand-in for connect: what it asks connect to send, and what it makes of Spotify's answers, including the empty answer of a command, `null` entries in search and the queue, and playlists that name their items `tracks` or `items`.
- `node --env-file=.env workers/spotify/live/proof.ts`: on the engine in `III_URL`, with the real `connect` started beside this worker and a stand-in for Spotify on loopback (`live/fake-spotify.ts`, written from Spotify's OAuth metadata and Web API description). It sets an operator app, signs in as a browser would, then searches, creates a playlist, adds by URI and by link, reorders, removes, finds a device, plays the playlist there from its second item, shuffles, sets the volume, queues, pauses and removes the playlist, and checks that a command with no active device is refused with its status, never Spotify's words. Afterwards it removes the account, the app, the secret and connect's records, and checks connect's output for any token. With `hold` it waits for Ctrl-C first, so `pnpm call spotify::…` can be tried by hand. It refuses to run while another `connect` or `spotify` is on the engine.

Not proven: the real Spotify. Development-mode limits, Spotify's own error texts, and which devices Spotify lists are as Spotify documents them.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Spotify signs people in, where its API is, whose a sign-in is |
| `src/shapes.ts` | Tracks, episodes, playlists, devices as handed out, and the references a caller gives |
| `src/contracts.ts`, `src/playback.contracts.ts` | The functions' contracts: catalog and playlists; devices, playback and queue |
| `src/saved.contracts.ts`, `src/listening.contracts.ts`, `src/approved.contracts.ts` | The contracts of the library, of what the person listens to, of who can open and change a playlist, and of removing somebody else's |
| `src/library.ts`, `src/playback.ts`, `src/saved.ts`, `src/listening.ts`, `src/approved.ts` | The handlers |
| `src/access.ts`, `src/other-access.ts` | Who can open and change a playlist, and the refusals about it |
| `src/functions.ts` | Every function, served together |
| `tests/` | The handlers against a stand-in for connect |
| `live/` | A proof on a real engine with real connect against a local stand-in for Spotify |
