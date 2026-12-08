---
name: photos
description: >-
  Lets a person pick photos and videos from their Google Photos and reads what they picked. Use it when a person wants to share some of their photos with an agent or an automation.
---

# photos

This worker reaches a person's Google Photos the only way Google allows since 2025: the person picks. `photos::sessions::create` answers a link; the person opens it, signed in to the same Google account, chooses photos and videos in Google's own page and presses Done; the worker then reads what they picked. Each function acts in one Google account connected through `signalbox-connect`; the worker holds no token. Every function takes the account's name as `account`, and uses the default account when it is left out.

It needs `signalbox-connect` on the same engine and a Google account with Photos turned on.

## When to Use

- A person wants to share photos or videos: `photos::sessions::create`, then give them `picker_link`.
- Waiting for them: `photos::sessions::get` every `poll_every_seconds` until `picked` is true; stop after `stop_polling_after_seconds`.
- Reading what they picked: `photos::media::list` with the session's id, page by page.
- Done with it: `photos::sessions::delete`, as Google asks.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It cannot search or browse a person's library; it sees only what they picked in a session.
- It does not download photos or videos. `base_url` needs the account's token and lasts an hour.
- It cannot upload, make albums or edit anything in Photos.
- `photos::media::list` fails with a 400 `ServiceRefused` while the person is still picking.
- A session ends at `expires_at`, or when deleted; what was picked in it is then out of reach.

## Functions

- `photos::sessions::create` — start picking: the link to give the person and how often to check.
- `photos::sessions::get` — whether the person has picked yet.
- `photos::media::list` — the photos and videos picked in a session.
- `photos::sessions::delete` — end a session and access to what was picked in it.
