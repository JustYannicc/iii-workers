---
name: audiobook-feed
description: >-
  A person's audiobooks as private podcast feeds, one per book and one for the whole library, served from their own engine: copies of the books they own on Audible, kept in storage, new books added as they buy them. Use it when a person wants a book in their podcast app, asks for a feed address, or asks which books are in their feeds.
---

# audiobook-feed

This worker turns books a person owns into podcast feeds their podcast app plays. Each book is copied once, through `audible::book::download`, into iii's `storage`; the feeds are routes of the engine's `http` worker, at `<privateAddress>/audiobooks/feed` for the library and `<privateAddress>/audiobooks/books/<asin>/feed` per book. Each answers only with its own token, which the person mints and keeps, on a private address; nothing is published, and the copies are for the person's own listening to books they own.

A book copied from Audible is one episode with its chapters inside; a book brought in from elsewhere in parts is one episode per part.

## When to Use

- A person wants a book in their podcast app: `audiobook-feed::books::add` with its ASIN and `marketplace` (both from `audible::library::list`), then give them the `feed` address once `status` is `ready`, and tell them to press **Copy address** on the book in the console's Audiobooks page (or `iii call audiobook-feed::feeds::mint asin=<asin>`), which makes its token: agents are denied minting, and a token is never asked for, repeated or guessed. An agent's call may wait for the person's yes, each call again too. A long book answers `copying` for minutes: call again with the same input, or let the scheduled sync finish it and read `audiobook-feed::books::list`. Don't repeat it for an imported book that is in the feeds: that copies it from Audible and replaces the import.
- A person asks for their feeds or what is in them: `audiobook-feed::books::list`, 50 books at a time in the order of their ASINs: while `next_cursor` is not null, ask again with it as `cursor` before saying what is there or not (`total` counts all). `audiobook-feed::books::get` has one book's chapters, files, narrators and summary. `library_feed` has every ready book, `has_token` says whether a feed has an address already, and `reach` whether a podcast app can open it (`this_machine` or `nowhere`: the person sets `privateAddress`).
- A person wants a book gone from the feeds: `audiobook-feed::books::remove`. Its files stay in storage, and `audiobook-feed::books::add` puts it in again as it was while they are there, until another copy or import replaces it. For an imported book leave `account` out.
- Audio already in storage (brought over from another server): `audiobook-feed::books::import` with its files in order, and the date each book had there as `added_at`, or old books show up as new. `OtherBucket` means the files are in a bucket the person has not named for imports (setting `importBuckets`): tell them. `StorageSilent` means storage did not answer and nothing was changed.
- A book shows `failed`: its `reason` says why; the next sync tries again within the hour.
- A person thinks a feed's token leaked: tell them to press **Replace address** in the console's Audiobooks page, or to run `iii call audiobook-feed::feeds::mint` with `replace: true` themselves (with its `asin`, or none for the library), which replaces the token, or `audiobook-feed::feeds::revoke` to close the feed; both are denied to agents. Without `replace`, minting for a feed that has a token refuses with `FeedHasToken`. Every app that uses the feed needs the new token.

## Boundaries

- It plays nothing and publishes nothing: the feeds work only in a podcast app that fetches from the person's own device on the engine's network (AntennaPod, Podcast Addict, Apple Podcasts by URL); apps that fetch through their own servers (Overcast, Pocket Casts, Castro) cannot reach it.
- It copies only books the person owns; Plus loans are not copied.
- New books are copied when `audible::on-purchase` says so (setting `copy: new`), or every book (`copy: all`); the first copy of a whole library is tens of gigabytes.

## Functions

- `audiobook-feed::books::list` — the books in the feeds, their state and feed addresses, some at a time
- `audiobook-feed::books::get` — one book whole: its chapters, files, narrators and summary
- `audiobook-feed::books::add` — copy one owned book into the feeds, or put one back that was taken out
- `audiobook-feed::books::remove` — take a book out of the feeds; its files stay
- `audiobook-feed::books::import` — put audio already in storage into the feeds, as a book that is not there yet
- `audiobook-feed::sync` — copy what is due now: books under way, failed ones, and with copy all the rest
- `audiobook-feed::on-new-book` — observes `audible::on-purchase` to copy a new book at once; not for agents
- `audiobook-feed::feeds::mint` — a token for one feed, shown once; `replace: true` where it has one; for the person, denied to agents
- `audiobook-feed::feeds::revoke` — close one feed until a new token is minted; for the person, denied to agents
