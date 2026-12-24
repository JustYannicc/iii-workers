# google-photos

A person's Google Photos as functions on the engine: they pick photos and videos in Google's own page and the worker reads what they picked, and the worker keeps albums of its own in their library, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

Photos is two services of the Google suite. One Google sign-in serves [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive), Photos and any other Google service a person turns on; turning one on later asks Google only for what it adds. Connect holds the OAuth credentials.

**Why picking.** Since 31 March 2025 Google's Photos Library API reaches only what an app made itself; the scopes that read a person's whole library are gone ([Google's notice](https://developers.google.com/photos/support/updates)). A person's own photos are reached through the [Picker API](https://developers.google.com/photos/picker/guides/get-started-picker): the app starts a session, the person opens its link and picks, and the app reads what was picked until the session ends.

**The two services.** `google-photos` is the Picker, on `photospicker.googleapis.com`. `google-photos-library` is the [Library API](https://developers.google.com/photos/library/reference/rest), on `photoslibrary.googleapis.com`, for albums this app makes and media items it uploaded. Each service has its own scopes. Both declare `https://lh3.googleusercontent.com` as a media origin. An account connected before that declaration must sign in again to approve the new address.

**Where it sits in iii.** Callers use [`photos`](https://github.com/JustYannicc/iii-workers/tree/main/workers/photos), the layer every device and automation adds to and reads from; this worker is the first library behind it (see [Behind the photos layer](#behind-the-photos-layer)), and keeps what only Google has (picking, enrichments, the Library API's own shapes, Takeout exports) under its own name. Downloads go into iii's `storage` worker so other workers can read them by bucket and key.

## Install

```sh
iii call compose::add worker=google-photos worker=connect worker=google-drive
```

`google-drive` is needed only by `google-photos::exports::list` and `::exports::read`, and iii's `storage` worker by `::exports::read` and `::media::download` to keep a file. Configure a bucket that supports signed PUT uploads. Adding a stored file through `photos::add` needs `storage::getObject` on its bucket. Inline adds work without storage.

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
#   "created_at": "2026-11-30T14:02:11Z", "width": 4032, "height": 3024 } ],
#   "next_page_token": null }
```

## Configuration

Changed while the worker runs with `configuration::set` on the worker's entry.

| Setting | Default | For |
| --- | --- | --- |
| `batchConcurrency` | 10 | How many items `google-photos::library-items::batch-get`, and the look at an album's photos before a change to it, read at once. Google's `batchGet` repeats a query key, which connect cannot send, so each item is one request against the project's Library quota |
| `exportBucket` | `photos` | Existing storage bucket for downloads under `media/` and Takeout files under `takeout/<archive id>/` |
| `exportEntryMaxMegabytes` | 64 | The largest file one `google-photos::exports::read` call copies, in MB. Each 4 MB is one ranged read through `google-drive`, one after another within the call, so a caller should wait at least a second for each 4 MB |

### Upgrading existing connections

Pause automated Photos calls before upgrading. Update Connect to a version that supports `api.media_origins`, then update Google Photos. Once the new service descriptions are registered, reconnect each Google account that already uses Picker or Library and confirm the media origin before resuming calls.

**Other Google services can be interrupted.** A Photos request made with the old account binding can mark the shared Google account `needs_sign_in`. Calls to other services on that account, including Gmail and Drive, can then fail until the person reconnects. Retrying the request cannot approve the new origin.

### Connect an account

Whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and turns on the **Google Photos Picker API** and the **Photos Library API** in its Google Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Photos is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google. **Google Photos Library** is a service of its own in the same list.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-photos","account":"personal"}'           # the Picker
pnpm call connect::accounts::sign-in '{"service":"google-photos-library","account":"personal"}'   # albums of its own
```

Besides Google's own scopes for who signed in:

| Service | Scope | For |
| --- | --- | --- |
| `google-photos` | `https://www.googleapis.com/auth/photospicker.mediaitems.readonly` | Start, read and end picking sessions, and read what was picked |
| `google-photos-library` | `https://www.googleapis.com/auth/photoslibrary.appendonly` | Upload media, make albums and add items and enrichments to them |
| `google-photos-library` | `https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata` | Read the albums and items this app made |
| `google-photos-library` | `https://www.googleapis.com/auth/photoslibrary.edit.appcreateddata` | Rename albums, set covers, take items out, describe items this app made |

## Functions

Every function but `google-photos::photos::version` takes `account`, the name of a connected Google account, and uses the default account without it.

| Through the API (28) | Through another route (14) | Not possible (2) |
| --- | --- | --- |
| `google-photos::sessions::create`: starts picking: the link the person opens, and how often to ask whether they are done |  |  |
| `google-photos::sessions::get`: whether the person has picked yet |  |  |
| `google-photos::media::list`: what they picked: id, photo or video, type, file name, when taken and size |  |  |
| `google-photos::media::download` copies one picked or app-created photo or video into storage |  |  |
| `google-photos::sessions::delete`: ends the session, and access to what was picked in it |  |  |
| `google-photos::albums::create`: makes an album of this app's |  |  |
| `google-photos::albums::get`: one album this app made: title, how many items, cover, link |  |  |
| `google-photos::albums::list`: the albums this app made |  |  |
| `google-photos::albums::update`: renames an album, or sets its cover |  |  |
| `google-photos::albums::add-enrichment`: adds a line of text, a place or a map of a journey to an album |  |  |
| `google-photos::albums::add-items`: puts up to 50 items this app uploaded into an album |  |  |
| `google-photos::albums::remove-items`: takes items out of an album |  |  |
| `google-photos::library-items::get`: one item this app uploaded |  |  |
| `google-photos::library-items::batch-get`: up to 50 items, each answering by itself |  |  |
| `google-photos::library-items::list`: the items this app uploaded |  |  |
| `google-photos::library-items::search`: items in one of its albums, or by type, days taken and content such as `FOOD` |  |  |
| `google-photos::library-items::update`: sets an item's description |  |  |
| `google-photos::exports::list`: the person's own Google Takeout archives in their Drive (Drive's API, through `google-drive`) |  |  |
| `google-photos::exports::read`: inside one Takeout archive, a page at a time by folder (an album or a year), or one of its files copied into storage; the archive is read in byte ranges through `google-drive`, so a part of any size is never downloaded whole |  |  |
| `google-photos::photos::version`: the backend contract it serves, `photos-backend/2` (for the layer) |  |  |
| `google-photos::photos::list`: this app's photos, or an album's (for the layer) |  |  |
| `google-photos::photos::search`: by kind and days taken; by words it refuses, the route being web-sessions (for the layer) |  |  |
| `google-photos::photos::get`: one photo (for the layer) |  |  |
| `google-photos::photos::albums::list`: this app's albums (for the layer) |  |  |
| `google-photos::photos::albums::create`: makes an album (for the layer) |  |  |
| `google-photos::photos::albums::add`: puts photos into an album (for the layer alone, which asks the person) |  |  |
| `google-photos::photos::albums::remove`: takes photos out of an album (for the layer alone, which asks the person) |  |  |
| `google-photos::photos::add` adds a photo or video for the layer |  |  |
|  | `google-photos::library::trash`: move photos to the trash, or restore them; web-sessions |  |
|  | `google-photos::library::update`: favourite, archive, change date, time or location; web-sessions |  |
|  | `google-photos::library::edit`: rotate, crop, apply a filter; web-sessions |  |
|  | `google-photos::my-albums::list`: their own albums and those shared with them; web-sessions |  |
|  | `google-photos::my-albums::update`: rename their own albums, add or remove their photos, on the person's approval (a shared album's members see it); web-sessions (the Library API changes only albums this app made) |  |
|  | `google-photos::albums::delete`: delete an album, theirs or this app's, on the person's approval (a shared album's members lose it); web-sessions (the Library API deletes no album) |  |
|  | `google-photos::sharing::share`: share photos or an album by link or with people, on the person's approval; web-sessions (taken out of the Library API on 31 March 2025) |  |
|  | `google-photos::shared-albums::join`: join an album shared with them, on the person's approval; web-sessions |  |
|  | `google-photos::shared-albums::leave`: leave an album shared with them, on the person's approval; web-sessions |  |
|  | `google-photos::people::list`: the people and pets Google recognises; web-sessions |  |
|  | `google-photos::memories::list`: memories and highlights; web-sessions |  |
|  | `google-photos::creations::create`: collages, animations, highlight videos; web-sessions |  |
|  | `google-photos::prints::order`: order prints and photo books; web-sessions; runs only on the person's approval of exactly that order, paying at most `max_total` |  |
|  | `google-photos::settings::update`: partner sharing, face groups, memories settings, every call on the person's approval (it can invite a partner); web-sessions |  |
|  |  | The **Locked Folder**: it opens only in the Photos app on a phone, behind that phone's lock, never on the web |
|  |  | **Backup settings**: they belong to the Photos app on each phone |

**Events:** none of its own. A photo added to the library is `photos::on-added`, raised by the `photos` layer.

```sh
pnpm --filter connect dev
pnpm --filter google-photos dev
pnpm call google-photos::sessions::create '{"max_items":10}'        # give the person picker_link
pnpm call google-photos::sessions::get '{"id":"<session id>"}'      # every poll_every_seconds, until picked
pnpm call google-photos::media::list '{"session_id":"<session id>"}'
pnpm call google-photos::media::download '{"source":"picked","session_id":"<session id>","id":"<item id>","type":"PHOTO"}'
pnpm call google-photos::sessions::delete '{"id":"<session id>"}'
pnpm call google-photos::albums::create '{"title":"Garden"}'
```

The person opens `picker_link` signed in to the same Google account. It cannot be shown in a frame; adding `/autoclose` closes the page once they press Done. Polling stops when `picked` is true or `stop_polling_after_seconds` has passed. Item ids stay the same across sessions. Google's base URL for an item's bytes is never answered: whoever holds one may be able to fetch the bytes, so it is kept like a credential.

### Downloading a photo or video

Call `google-photos::media::download` with the item's `id`, `type` and the same `account` you used to list it. For `source: "picked"`, include `session_id` and download before ending the session. The worker pages through the selection until it finds the item. For `source: "library"`, omit `session_id`. The Library API can read only items the app created.

Connect fetches the [media bytes](https://developers.google.com/photos/overview/access-media-items) using that service's token. A photo uses `=d` by default. Give `width`, `height` or both for a smaller version. A video uses `=dv` and accepts no dimensions. Downloads must fit Connect's `most_answer_megabytes` limit. For larger originals use a Takeout archive.

A successful copy returns `bucket`, `key`, `bytes` and `content_type`. Each call creates a new object under `media/` with a random key. The copy remains accessible to readers of the bucket after the session ends. Deleting the session does not delete the copy.

A Picker id cannot go into an album. Google accepts only Library items this app uploaded.

## Not built yet

What a person can do in Google Photos that Google's API does not offer, or that connect cannot carry yet, each has its function already, with the input and output it will keep. It fails with `NotOffered`, naming what is missing and the route planned, so the gap is never silent and a caller's code does not change the day the route is built. They are the middle column above.

The web-sessions route is Google Photos' own pages at photos.google.com, signed in as the person, through the shared web-sessions route that connect holds the sign-in for; nothing here signs in. The layer’s `photos::list` and `photos::search` reach only what this app added or refuse with the route (see [Behind the photos layer](#behind-the-photos-layer) and [The whole library](#the-whole-library)).

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Photos (or Photos Library) is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google, connect or storage could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Google answered with an error: 400 from `google-photos::media::list` while the person is still picking, 404 for a session that ended, 403 once it expired; 404 for an unknown album or item and 400 for a malformed id; `google-photos::library-items::batch-get` answers those two per item and fails the call on any other status. Storage can refuse a download or Takeout copy if the bucket is missing or disallows uploads. Takeout also requires a google-drive version that reads ranges | Read its `reason` |
| `UnexpectedAnswer` | Google answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `MediaUnavailable` | The session lacks the item, its type differs or a video is not ready | Check the selection and type, or wait for the video to finish processing |
| `NeedsPersonApproval` | A change to an album or item without the person's approval of exactly this call; nothing was sent | Ask in a way the person can approve |
| `NotAsApproved` | The album, or an item, is not called what the call says any more (or an item's description is another); nothing was changed | Read it again and ask with what it says now |
| `AnswerTooLarge` | The file exceeds Connect's response limit | Request a smaller photo or use Takeout |
| `UnreadableArchive` | `google-photos::exports::read` on what is no zip (Takeout's `.tgz` cannot be read in parts), a Google file, a broken archive, a path it does not hold or one that cannot name a file in storage (`..`), a file larger than `exportEntryMaxMegabytes`, a file that does not unpack to what the archive says, or a cursor it did not give | Read its `reason`; for a `.tgz`, schedule the export as `.zip` |

## Behind the photos layer

`google-photos` serves the [`photos` backend contract](https://github.com/JustYannicc/iii-workers/tree/main/workers/photos#the-backend-contract), `photos-backend/2`, as `google-photos::photos::*`, marked internal so callers see `photos::*`; `google-photos::photos::version` says the version, which the layer asks before calling the others. Lists page with `limit` and `cursor`, Google's own page token inside. Each is built over the Library API and answers what Google allows:

| Function | Does | Through |
| --- | --- | --- |
| `google-photos::photos::list` | Photos, or an album's; `partial` says only this app's are seen | `mediaItems.list`, or `mediaItems:search` by album |
| `google-photos::photos::search` | By kind and days taken; by words it fails with `NotOffered` (not in the API; route: web-sessions) | `mediaItems:search` with filters |
| `google-photos::photos::get` | One photo | `mediaItems.get` |
| `google-photos::photos::add` | One photo or video | [Raw upload](https://developers.google.com/photos/library/guides/upload-media), then [`mediaItems.batchCreate`](https://developers.google.com/photos/library/reference/rest/v1/mediaItems/batchCreate) |
| `google-photos::photos::albums::list`, `::create`, `::add`, `::remove` | Albums this app made; `partial` on the list; the last two compare the names they are given before they change anything | `albums.*` |

Use `photos::add` with a filename of up to 255 characters and either canonical base64 with an image or video content type, or a bucket and key whose object has that type. Both paths take one complete file up to 10 MiB. An optional description must be written by the person and shorter than 1,000 characters. Google takes capture metadata from the file. Explicit `taken_at` or `location` overrides return `NotOffered` before upload.

The worker selects one Library account for both calls. It sends the bytes as `application/octet-stream` with the media type in `X-Goog-Upload-Content-Type` and `X-Goog-Upload-Protocol` set to `raw`. Both calls use Connect’s owner-only `request-secret` because both replies carry the upload token. Keep these two protected paths in the service description when rolling back. Connect refuses to remove that protection while the suite has accounts.

Only the second call changes the library. A failed upload stops there. A successful HTTP response to the second call can still contain an item error. The worker checks the result against the upload token. If creation is uncertain, including a lost reply or contradictory results, it returns `OutcomeUnknown`. Check the library before trying again.

Connect's failures become the contract's: a missing or signed-out account is `NeedsPerson` with its sign-in link; a 404 or 400 on one photo `NotFound` (on an album's list with a page token, only a 404, as a 400 can be the token); a rate limit (429) `LibraryUnavailable`, as Google did nothing; on a read, connect away or Google failing (5xx) `LibraryUnavailable`; on a change, those and an answer that could not be read `OutcomeUnknown`, since Google may have made it; on a read, an answer that could not be read, or one too large, `BackendFailed` (`unexpected_answer`, `answer_too_large`); anything else Google refuses, a 403 included (it can mean the account must grant a scope again), `LibraryRefused`; a failure connect may add later, on a read `BackendFailed` with its name as the code and on a change `OutcomeUnknown`. An `account` that is not a name connect allows (lowercase letters, digits and `-`, up to 32) is refused as input by the contract, before anything is sent.

The contract asks for lists with the most recently added first, which the layer's watcher relies on to find new photos. What Google says of it: its [guide to listing](https://developers.google.com/photos/library/guides/list) says `mediaItems.list` answers "ordered from most to least recent", without saying recent by which time (taken or added), and that an album's items come "by their order in the album", which the person can change; the [method's reference](https://developers.google.com/photos/library/reference/rest/v1/mediaItems/list) states no order, and says a page may hold fewer items than asked. `google-photos::photos::list` passes Google's order on as it comes. If it is by time taken rather than added, the watcher still finds a photo taken after the newest of its last look; one added with an older date taken sorts among older photos: a look still raises it when it lands within the pages it reads (at least the newest 100) above the oldest photo it knew there, and takes it as seen, without an event, when it sorts below them. The layer announces a successful `photos::add` directly.

## The whole library

Google's Library API sees only what the same OAuth client added ([31 March 2025](https://developers.google.com/photos/support/updates)), so everything else in a person's library needs another route. Compared:

| Route | Covers | Originals | Live | What the person does once | Status |
| --- | --- | --- | --- | --- | --- |
| **web-sessions** on photos.google.com (a signed-in web session) | Every photo and album as the web shows them, shared albums, search by people, places and things, edits and favourites | No: metadata and views, not bulk originals | Yes | Signs in once in that browser session | Not built: the functions refuse with this route |
| **Google Takeout**, scheduled, to Drive | Every photo and video, with JSON metadata beside each; albums as folders | Yes | No: a snapshot every two months for a year; the person schedules it again after | Schedules a Photos-only export to Drive at takeout.google.com | Built: `google-photos::exports::list` finds the archives, `google-photos::exports::read` lists inside one and copies files into storage |
| **Data Portability API** | Not Google Photos: of photos, its resource groups hold only those posted on Maps, uploaded to Street View or saved to a collection |  |  |  | Not a route |

Recommended: both. web-sessions for live reads behind `photos::list`, `photos::search` and `photos::get` (what is there now, albums, search by what is in a photo), and the scheduled Takeout export as the archive of originals with their metadata. Neither costs more than the person's time once: Takeout writes into the person's Drive storage, and a web session reads at a person's pace.

## Permissions

Open to agents: `google-photos::sessions::get` and `google-photos::media::list` show only what the person chose to share in Google's own page, and the album and item reads show only what this app put in the library itself. Copying a file with `google-photos::media::download` requires approval. Starting and ending a picking session and making a new, empty album are open too: nothing in the library changes, and nobody else sees it. **Every change to an album or an item asks the person first.** Google removed the permission that says whether an album is shared, so the worker cannot tell who sees a change: each runs only on the person's approval of exactly that call, whose line names the album and the items. `google-photos::exports::list` and the layer's `google-photos::photos::*` are not listed: the first reads the person's Drive, whose reads need approval in `google-drive` too, and the second are for the `photos` layer to call, under its own permissions. `google-photos::sharing::share`, `google-photos::settings::update` (inviting a partner reaches another person), `google-photos::my-albums::update`, `google-photos::albums::delete` and joining or leaving a shared album (their members see it) are marked `onBehalf: "sends"`, and `google-photos::prints::order` (it spends money) `"spends"`: they go in the deployment's approval-gate `always_ask`, each runs only on the person's approval of exactly that call, and today each refuses (`refuses` in its contract) without asking; their `::describe` functions, which change nothing, are open. The other writes change only the person's own library (`onBehalf: "nobody_else"`).

## Not here

- **Shared albums** (`albums.share`, `sharedAlbums.*`) need the `photoslibrary.sharing` scope, which Google removed on 31 March 2025.

## Proving it without a Google account

`pnpm --filter google-photos test tests/library-add.test.ts` exercises uploads with in-memory storage and Connect. `pnpm --filter google-photos test` also exercises downloads with synthetic Picker and Library answers through `connect/testing` and a local stand-in for signed storage uploads.

`live/fake.ts` is an in-memory Picker and `live/library-fake.ts` an in-memory Library for the stand-in in [`google-suite`](https://github.com/JustYannicc/iii-workers/tree/main/packages/google-suite#proving-a-google-worker-without-a-google-account). A new session waits for the person, and the second time it is read the person has picked one photo and one video. Each account's Library starts with one photo and one video this app uploaded, and no albums.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Both services in the Google suite: addresses and scopes |
| `src/contracts.ts` | Every contract: the Picker's, the Library's (`src/album-contracts.ts`, `src/item-contracts.ts`), the layer's backend (`src/library-contracts.ts`), the exports (`src/export-contracts.ts`) and what is not built yet (`src/planned-contracts.ts`) |
| `src/media-contract.ts`, `src/media-download.ts`, `src/storage.ts` | Selecting one item, downloading its bytes and uploading to storage. Takeout uses the same signed upload. |
| `src/picker.ts`, `src/albums.ts`, `src/library-items.ts`, `src/change-lines.ts` | The handlers, and the lines the person approves for a change |
| `src/library-backend.ts`, `src/library-add.ts`, `src/library-failures.ts` | google-photos behind the `photos` layer: the backend contract over the Library API, and connect's failures as the contract's |
| `src/exports.ts`, `src/export-read.ts` | Takeout archives in the person's Drive; reading inside one |
| `src/takeout-zip.ts`, `src/takeout-entries.ts`, `src/takeout-store.ts` | A zip archive read in byte ranges (zip64 included); what a file in a Takeout archive is; one file copied into storage through a signed upload, checked against the archive's size and CRC-32 |
| `src/planned-contracts.ts`, `src/planned.ts` | What is not built yet: contracts with their final input and output, and handlers that refuse with the route |
| `src/library-shapes.ts`, `src/note.ts` | The Library's answers and outputs; the wide event |
| `tests/` | The handlers against a stand-in for connect |
| `live/` | The Picker and the Library faked for a proof on a local engine |
