# google-photos

A person's Google Photos as functions on the engine: they pick photos and videos in Google's own page and the worker reads what they picked, and the worker keeps albums of its own in their library, for any Google account connected through [`signalbox-connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

Photos is two services of the Google suite. One Google sign-in serves [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive), Photos and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

**Why picking.** Since 31 March 2025 Google's Photos Library API reaches only what an app made itself; the scopes that read a person's whole library are gone ([Google's notice](https://developers.google.com/photos/support/updates)). A person's own photos are reached through the [Picker API](https://developers.google.com/photos/picker/guides/get-started-picker): the app starts a session, the person opens its link and picks, and the app reads what was picked until the session ends.

**The two services.** `google-photos` is the Picker, on `photospicker.googleapis.com`. `google-photos-library` is the [Library API](https://developers.google.com/photos/library/reference/rest), on `photoslibrary.googleapis.com`, for albums this app makes and media items it uploaded. Connect sends a service's token to one origin only, so they are two services, and a person turns on each by itself.

**Where it sits in iii.** iii has no photo-library layer, so this worker is it. The files' bytes belong to other workers, [`signalbox-media`](https://github.com/JustYannicc/iii-workers/tree/main/workers/media) and iii's `storage`, once connect can carry them (see [Not here](#not-here)).

## Install

```sh
iii call compose::add worker=google-photos worker=signalbox-connect
```

## Quickstart

With a Google account connected and Photos turned on for it (see Configuration), a person picks and the worker reads what they picked:

```sh
iii call google-photos::sessions::create max_items=10
# { "id": "…", "picker_link": "https://photos.google.com/picker/…", "picked": false,
#   "poll_every_seconds": 5, "stop_polling_after_seconds": 1800, "expires_at": "…" }

iii call google-photos::sessions::get id=<session id>   # every poll_every_seconds, until picked
# { "id": "…", "picked": true, "poll_every_seconds": null, "stop_polling_after_seconds": null, … }

iii call google-photos::media::list session_id=<session id>
# { "items": [ { "id": "…", "type": "PHOTO", "mime_type": "image/jpeg", "filename": "IMG_0412.jpg",
#   "created_at": "2026-11-30T14:02:11Z", "width": 4032, "height": 3024, "base_url": "https://lh3.googleusercontent.com/…" } ],
#   "next_page_token": null }
```

## Configuration

Changed while the worker runs with `configuration::set` on the worker's entry.

| Setting | Default | For |
| --- | --- | --- |
| `batchConcurrency` | 10 | How many items `google-photos::library-items::batch-get` reads at once. Google's `batchGet` repeats a query key, which connect cannot send, so each item is one request against the project's Library quota |

### Connect an account

Whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and turns on the **Google Photos Picker API** and the **Photos Library API** in its Google Cloud project. A person then opens `<public_url>/connect`, ticks Photos and Photos Library under **Google**, presses **Connect Google** and agrees at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-photos","account":"personal"}'           # the Picker
pnpm call connect::accounts::sign-in '{"service":"google-photos-library","account":"personal"}'   # albums of its own
```

Besides Google's own scopes for who signed in:

| Service | Scope | For |
| --- | --- | --- |
| `google-photos` | `https://www.googleapis.com/auth/photospicker.mediaitems.readonly` | Start, read and end picking sessions, and read what was picked |
| `google-photos-library` | `https://www.googleapis.com/auth/photoslibrary.appendonly` | Make albums, add items and enrichments to them |
| `google-photos-library` | `https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata` | Read the albums and items this app made |
| `google-photos-library` | `https://www.googleapis.com/auth/photoslibrary.edit.appcreateddata` | Rename albums, set covers, take items out, describe items this app made |

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `google-photos::sessions::create` | Starts picking: the link the person opens, and how often to ask whether they are done |
| `google-photos::sessions::get` | Whether the person has picked yet |
| `google-photos::media::list` | What they picked: id, photo or video, type, file name, when taken, size, and where the bytes are |
| `google-photos::sessions::delete` | Ends the session, and access to what was picked in it |
| `google-photos::albums::create`, `google-photos::albums::get`, `google-photos::albums::list` | Albums this app made: title, how many items, cover, link |
| `google-photos::albums::update` | Renames an album, or sets its cover |
| `google-photos::albums::add-enrichment` | Adds a line of text, a place or a map of a journey to an album |
| `google-photos::albums::add-items`, `google-photos::albums::remove-items` | Puts up to 50 items this app uploaded into an album, or takes them out |
| `google-photos::library-items::get`, `google-photos::library-items::batch-get`, `google-photos::library-items::list` | Items this app uploaded: one, up to 50 each answering by itself, or all |
| `google-photos::library-items::search` | Items this app uploaded in one of its albums, or by type, days taken and content such as `FOOD` |
| `google-photos::library-items::update` | Sets an item's description |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-photos dev
pnpm call google-photos::sessions::create '{"max_items":10}'        # give the person picker_link
pnpm call google-photos::sessions::get '{"id":"<session id>"}'      # every poll_every_seconds, until picked
pnpm call google-photos::media::list '{"session_id":"<session id>"}'
pnpm call google-photos::sessions::delete '{"id":"<session id>"}'
pnpm call google-photos::albums::create '{"title":"Garden"}'
```

The person opens `picker_link` signed in to the same Google account. It cannot be shown in a frame; adding `/autoclose` closes the page once they press Done. Polling stops when `picked` is true or `stop_polling_after_seconds` has passed. Item ids stay the same across sessions; a `base_url` works for an hour.

Picked items cannot go into the worker's albums: Google lets an app add only items it uploaded itself, and uploading needs bytes (see [Not here](#not-here)).

## Not built yet

What a person can do in Google Photos that Google's API does not offer, or that connect cannot carry yet, each has its function already, with the input and output it will keep. It fails with `NotOffered`, naming what is missing and the route planned, so the gap is never silent and a caller's code does not change the day the route is built.

| Function | A person can | Route planned |
| --- | --- | --- |
| `google-photos::library::list` | Browse their whole library | The browser worker on photos.google.com; or a Google Takeout export they start |
| `google-photos::library::search` | Search by people, places, things or text | The browser worker |
| `google-photos::library::trash` | Move photos to the trash, or restore them | The browser worker |
| `google-photos::library::update` | Favourite, archive, change date, time or location | The browser worker |
| `google-photos::library::edit` | Rotate, crop, apply a filter (adjustments and Magic Eraser need inputs of their own when built) | The browser worker |
| `google-photos::my-albums::list` | See their own albums and those shared with them | The browser worker |
| `google-photos::my-albums::update` | Rename their own albums, add or remove their photos | The browser worker (the Library API changes only albums this app made) |
| `google-photos::albums::delete` | Delete an album, theirs or this app's | The browser worker (the Library API deletes no album) |
| `google-photos::sharing::share` | Share photos or an album by link or with people | The browser worker (Google took sharing out of the Library API on 31 March 2025) |
| `google-photos::shared-albums::join`, `google-photos::shared-albums::leave` | Join or leave an album shared with them | The browser worker (taken out of the Library API on 31 March 2025) |
| `google-photos::people::list` | See the people and pets Google recognises | The browser worker |
| `google-photos::memories::list` | See memories and highlights | The browser worker |
| `google-photos::creations::create` | Make collages, animations, highlight videos | The browser worker |
| `google-photos::prints::order` | Order prints and photo books | The browser worker |
| `google-photos::settings::update` | Partner sharing, face groups, memories settings | The browser worker |
| `google-photos::media::download` | Download a photo or video | Connect carrying bytes from `lh3.googleusercontent.com` |
| `google-photos::library-items::upload` | Upload photos and videos | Connect carrying bytes and upload headers |

The browser route needs iii's `browser` worker with a profile in which a person has signed in to the Google account once; Google refuses most automated sign-ins, so a person does it by hand. Nothing here signs in.

Not possible for any route: the **Locked Folder** opens only in the Photos app on a phone, behind that phone's lock, never on the web, and **backup settings** belong to the Photos app on each phone.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Photos (or Photos Library) is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Google answered with an error: 400 from `google-photos::media::list` while the person is still picking, 404 for a session that ended, 403 once it expired; 404 for an unknown album or item and 400 for a malformed id; `google-photos::library-items::batch-get` answers those two per item and fails the call on any other status | Read its `reason` |
| `UnexpectedAnswer` | Google answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Permissions

Open to agents: `google-photos::sessions::get` and `google-photos::media::list` show only what the person chose to share in Google's own page, and the album and item reads show only what this app put in the library itself. Everything that makes, changes or deletes needs approval: `google-photos::sessions::create` (nothing in the library changes, but it makes a session on Google's side, which Google limits per person), `google-photos::sessions::delete`, and every album and item change.

## Not here

- **The bytes of an item.** `base_url` answers only with the account's token, on `lh3.googleusercontent.com`. Connect carries files both ways (`service.download`, base64 answers up to `most_answer_megabytes`, 10 by default), but only to and from a service's own origin, and neither `google-photos` nor `google-photos-library` is on `lh3.googleusercontent.com`. Until connect can reach that origin, nothing here hands a photo or video to the media or storage worker.
- **Uploading** (`mediaItems.batchCreate`) needs an upload of the file's bytes first (a raw-bytes POST to `/v1/uploads` with the headers `X-Goog-Upload-Protocol` and `X-Goog-Upload-Content-Type`: connect carries the bytes and a per-call `accept`, but no other per-request headers). Without it, the Library holds only what this app uploaded some other way, and `google-photos::albums::add-items` has nothing of the person's to add.
- **Shared albums** (`albums.share`, `sharedAlbums.*`) need the `photoslibrary.sharing` scope, which Google removed on 31 March 2025.

## Proving it without a Google account

`live/fake.ts` is an in-memory Picker and `live/library-fake.ts` an in-memory Library for the stand-in in [`google-suite`](https://github.com/JustYannicc/iii-workers/tree/main/packages/google-suite#proving-a-google-worker-without-a-google-account). A new session waits for the person, and the second time it is read the person has picked one photo and one video. Each account's Library starts with one photo and one video this app uploaded, and no albums.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Both services in the Google suite: addresses and scopes |
| `src/contracts.ts` | The Picker's contracts, and the Library's from `src/album-contracts.ts` and `src/item-contracts.ts` |
| `src/picker.ts`, `src/albums.ts`, `src/library-items.ts` | The handlers |
| `src/planned-contracts.ts`, `src/planned.ts` | What is not built yet: contracts with their final input and output, and handlers that refuse with the route |
| `src/library-shapes.ts`, `src/note.ts` | The Library's answers and outputs; the wide event |
| `tests/` | The handlers against a stand-in for connect |
| `live/` | The Picker and the Library faked for a proof on a local engine |
