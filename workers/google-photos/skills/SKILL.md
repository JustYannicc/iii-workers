---
name: google-photos
description: >-
  Lets a person pick photos and videos from their Google Photos and reads what they picked, and keeps albums of its own in their library. Use it when a person wants to share some of their photos with an agent or an automation, or wants an album an agent maintains.
---

# google-photos

This worker reaches a person's Google Photos the only ways Google allows since 2025. Their own photos are reached by picking: `google-photos::sessions::create` answers a link; the person opens it, signed in to the same Google account, chooses photos and videos in Google's own page and presses Done; the worker then reads what they picked. Separately, the worker can keep albums of its own in their library and read and describe media items it uploaded itself; it never sees the person's other albums or photos that way.

Each function acts in one Google account connected through `signalbox-connect`; the worker holds no token. Every function takes the account's name as `account`, and uses the default account when it is left out. Picking needs the `google-photos` service turned on for the account; albums and library items need `google-photos-library`.

## When to Use

- A person wants to share photos or videos: `google-photos::sessions::create`, then give them `picker_link`.
- Waiting for them: `google-photos::sessions::get` every `poll_every_seconds` until `picked` is true; stop after `stop_polling_after_seconds`.
- Reading what they picked: `google-photos::media::list` with the session's id, page by page. When done, `google-photos::sessions::delete`, as Google asks.
- A person wants an album the agent keeps, with notes, places or a map of a trip: `google-photos::albums::create`, then `google-photos::albums::add-enrichment`.
- Reading or describing media items this app uploaded: `google-photos::library-items::*`. This worker cannot upload yet, so for most accounts there are none; a person's own photos come from picking.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It cannot search or browse a person's own library yet; it sees only what they picked in a session, and what this app made. `google-photos::library::*`, `::my-albums::list`, `::sharing::share`, `::people::list`, `::memories::list`, `::creations::create`, `::prints::order`, `::settings::update`, `::media::download` and `::library-items::upload` exist and fail with `NotOffered`, which names the planned route: offer the person picking instead, or tell them the route.
- Picked items cannot go into the app's albums: Google lets an app add only items it uploaded, and this worker cannot upload yet.
- It does not download photos or videos. A `base_url` needs the account's token and lasts an hour.
- It cannot share albums: Google removed that in 2025.
- `google-photos::media::list` fails with a 400 `ServiceRefused` while the person is still picking.
- `google-photos::library-items::search` takes an album or filters, not both.
- A session ends at `expires_at`, or when deleted; what was picked in it is then out of reach.

## Functions

- `google-photos::sessions::create` — start picking: the link to give the person and how often to check.
- `google-photos::sessions::get` — whether the person has picked yet.
- `google-photos::media::list` — the photos and videos picked in a session.
- `google-photos::sessions::delete` — end a session and access to what was picked in it.
- `google-photos::albums::create` / `google-photos::albums::get` / `google-photos::albums::list` — albums this app made.
- `google-photos::albums::update` — rename an album or set its cover.
- `google-photos::albums::add-enrichment` — add text, a place or a map of a journey to an album.
- `google-photos::albums::add-items` / `google-photos::albums::remove-items` — put items this app uploaded into an album, or take them out.
- `google-photos::library-items::get` / `google-photos::library-items::batch-get` / `google-photos::library-items::list` — items this app uploaded.
- `google-photos::library-items::search` — items this app uploaded, by album, type, days or content.
- `google-photos::library-items::update` — set an item's description.
- `google-photos::library::list` / `google-photos::library::search` / `google-photos::library::trash` / `google-photos::library::update` / `google-photos::library::edit` — not built yet: fail with `NotOffered`.
- `google-photos::my-albums::list` / `google-photos::sharing::share` / `google-photos::people::list` / `google-photos::memories::list` / `google-photos::creations::create` / `google-photos::prints::order` / `google-photos::settings::update` — not built yet: fail with `NotOffered`.
- `google-photos::media::download` / `google-photos::library-items::upload` — wait on connect carrying bytes: fail with `NotOffered`.
