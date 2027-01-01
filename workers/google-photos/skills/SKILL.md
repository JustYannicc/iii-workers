---
name: google-photos
description: >-
  Google Photos behind the photos layer, and what only Google has. Google lets an app list only what it added itself, so a person's own photos come from picking here: use this worker to let a person pick photos and videos to share, to keep albums with notes, places and maps, or to find their Takeout archives; photos::* reaches the library behind the layer, which for Google is only what this app added.
---

# google-photos

To add, list or search a person's photos, use the `photos` layer (`photos::add`, `photos::list`, `photos::search`): this worker is the Google library behind it. Call this worker for what only Google has: picking, albums with enrichments, the Library API's own shapes, Takeout archives.

This worker reaches a person's Google Photos the only ways Google allows since 2025. Their own photos are reached by picking: `google-photos::sessions::create` answers a link; the person opens it, signed in to the same Google account, chooses photos and videos in Google's own page and presses Done; the worker then reads what they picked. Separately, the worker can keep albums of its own in their library and read and describe media items it uploaded itself; it never sees the person's other albums or photos that way.

Each function acts in one Google account connected through `connect`; the worker holds no token. Every function but `google-photos::photos::version` takes the account's name as `account`, and uses the default account when it is left out. Picking needs the `google-photos` service turned on for the account; albums and library items need `google-photos-library`.

## When to Use

- A person wants to share photos or videos: `google-photos::sessions::create`, then give them `picker_link`.
- Waiting for them: `google-photos::sessions::get` every `poll_every_seconds` until `picked` is true; stop after `stop_polling_after_seconds`.
- Reading what they picked: `google-photos::media::list` with the session's id, page by page. Look at one picked photo with `google-photos::media::view`: it answers a picture you can see, which goes to the company whose model you run on and stays in this chat. Download any requested items before ending access with `google-photos::sessions::delete`.
- A person wants an album the agent keeps, with notes, places or a map of a trip: `google-photos::albums::create`, then `google-photos::albums::add-enrichment`.
- Reading or describing media items this app uploaded: `google-photos::library-items::*`.
- The person's whole library as an archive: `google-photos::exports::list` finds their scheduled Takeout exports in Drive (Google Drive must be on for the account); `google-photos::exports::read` lists inside one a page at a time, by folder (an album or a year, named in the account's language), and with `path` copies one file into storage. When a photo was taken is in the JSON beside it (a `METADATA` entry), copied the same way.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It sees only what the person picked in a session, and what this app made. Browsing and searching go through `photos::list` and `photos::search`, which answer `partial` or `NotOffered` with the route. Their own albums, sharing, people, memories, edits, prints and settings are not built yet: the functions marked "not built yet" below fail with `NotOffered`, which names the planned route. Offer picking instead, or tell the person the route.
- Use `photos::add` to upload an image or video up to 10 MiB from inline base64 or storage. Use only the person’s own words for a description. `photos::albums::add` then puts it into an album this app made, once the person says yes. A Picker id cannot be added directly.
- Google reads capture time and location from the file. Explicit overrides return `NotOffered`. On `OutcomeUnknown`, check the library before trying again.
- Download with the same account, item id and type as the listing. Use `source: "picked"` with `session_id`, or `source: "library"` without a session for an item the app created. Each download writes a new copy that survives session deletion. Pass the returned bucket and key to other workers. Google’s base URL stays private.
- Use width or height only for photo previews. On `AnswerTooLarge`, request a smaller photo or use Takeout. On `MediaUnavailable`, check the selection and type or wait for video processing.
- `google-photos::media::list` fails with a 400 `ServiceRefused`, code `FAILED_PRECONDITION`, while the person is still picking.
- `google-photos::library-items::search` takes an album or filters, not both.
- A session ends at `expires_at`, or when deleted; what was picked in it is then out of reach.
- An item in which something was changed on the way (connect says `blanked`) is not stored, and `google-photos::media::download` fails: the person can download it in Google Photos.

## Functions

- `google-photos::sessions::create` — start picking: the link to give the person and how often to check.
- `google-photos::sessions::get` — whether the person has picked yet.
- `google-photos::media::list` — the photos and videos picked in a session.
- `google-photos::media::view` — one picked photo as a picture you can see.
- `google-photos::media::download` — copy one picked or app-created photo or video into storage.
- `google-photos::sessions::delete` — end a session and access to what was picked in it.
- `google-photos::albums::create` / `google-photos::albums::get` / `google-photos::albums::list` — albums this app made.
- `google-photos::albums::update` — rename an album or set its cover; asks the person.
- `google-photos::albums::add-enrichment` — add text, a place or a map of a journey to an album; asks the person.
- `google-photos::albums::add-items` / `google-photos::albums::remove-items` — put items this app uploaded into an album, or take them out; asks the person.
- `google-photos::library-items::get` / `google-photos::library-items::batch-get` / `google-photos::library-items::list` — items this app uploaded.
- `google-photos::library-items::search` — items this app uploaded, by album, type, days or content.
- `google-photos::library-items::update` — set an item's description; asks the person. Google never says whether an album or item is shared, so each of these names what it changes as it is called now, and fails with `NotAsApproved` when it is called otherwise.
- `google-photos::library::trash` / `google-photos::library::update` / `google-photos::library::edit` — not built yet: fail with `NotOffered`.
- `google-photos::my-albums::list` / `google-photos::my-albums::update` / `google-photos::albums::delete` / `google-photos::sharing::share` / `google-photos::shared-albums::join` / `google-photos::shared-albums::leave` / `google-photos::people::list` / `google-photos::memories::list` / `google-photos::creations::create` / `google-photos::prints::order` / `google-photos::settings::update` — not built yet: fail with `NotOffered`.
- `google-photos::exports::read` — inside one Takeout archive, read in byte ranges; a `.tgz` archive fails with `UnreadableArchive` (choose `.zip` in Takeout).
- `google-photos::exports::list` — the person's own Takeout archives in their Drive, where a scheduled Photos export lands.
- `google-photos::photos::list` / `::get` / `::search` / `::add` / `::albums::list` / `::albums::create` / `::albums::add` / `::albums::remove` — the `photos` layer's backend, called by `photos::*`; call the layer instead.
