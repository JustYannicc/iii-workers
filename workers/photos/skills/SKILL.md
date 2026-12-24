---
name: photos
description: >-
  One photo library for every caller: add a photo or video, list, search and read photos, and keep albums, whatever library (Google Photos or another) is behind it. Use it when a person or an automation wants a photo saved to their library, found again or put in an album.
---

# photos

This worker is a person's photo library as one set of functions. A phone's camera roll, a computer, a screenshot tool or an automation adds a photo with `photos::add`; anyone finds it again with `photos::list` or `photos::search`. Which library a call goes to is the worker's setting: callers never name the service behind it, only, when the person keeps more than one, a library by name (`library`, from `photos::libraries::list`).

Ids look like `google-photos:google-photos:-:AF1Qip…` (library, backend, account, the library's own id): pass them back as they are, and the call goes to the library they came from. It needs a library worker running behind it, such as `google-photos` with a connected Google account.

## When to Use

- Save a photo or video to the person's library: `photos::add` with the file as base64 (up to 10 MiB) or an object in iii's `storage` (`{bucket, key}`), optionally `taken_at`, `location`, `description`.
- Show recent photos, or an album's: `photos::list`, up to `limit` (100) a page; pass `next_cursor` back as `cursor` to read on. Every list pages so.
- Find photos by kind or the days taken: `photos::search` with `type`, `from`, `to`; by words with `text` where the library offers it.
- Keep albums: `photos::albums::list`, `::create`, `::add`, `::remove`. The last two take the album's title and each photo's file name as they are now (empty where there is none), since the person reads them.
- React to new photos without polling: observe `photos::on-added`.

## Boundaries

- A library may show only part of itself: `partial` on a list or a search says what is left out and how the rest will be reached. Google's API, for one, sees only what this app added.
- What a library cannot do yet fails with `NotOffered`, naming the route planned (`why`: `not_in_api`, `needs_connect`); what the layer does not carry (`not_in_contract`: originals, trash, deleting, editing, favourites, places, people, memories, shared albums, sharing) names a library's own function. Tell the person; do not retry.
- `NeedsPerson` means a person signs in or connects the account first: give them `sign_in_url` when there is one.
- `LibraryUnavailable` means the library's worker is not running, a read did not answer, or photos has no settings it accepts yet (`photos::on-config-change` says why); nothing changed. Try later; if it lasts, the settings need fixing.
- `OutcomeUnknown` means a change may or may not have happened (no answer in time, a crash): look (`photos::list`, `photos::albums::list`) before sending it again. `LibraryRefused` means the library said no.
- `photos::albums::add` and `::remove` run only on the person's approval of exactly that call (`NeedsPersonApproval`), since an album may be shared; `NotAsApproved` means the album or a photo was renamed meanwhile: read it again and ask anew. `photos::add` takes no `album_id`: add the photo, then put it into the album.
- Photos of one library cannot go into another's album; an id from before a library's backend or account changed is `ForeignId`, and a cursor of another list or library `BadCursor`: list again.
- `BackendFailed` is the library failing for a reason of its own (`code`, such as `quota_exceeded`); after a change, look before sending it again. `ContractMismatch` means the library's worker is on another version than this one: it needs updating, and retrying does not help.
- `photos::on-added` may come more than once for one photo: deduplicate on `event_id`.
- `photos::share`, `photos::partner-sharing::update` and joining or leaving a shared album reach other people as the person: once offered, they run only on the person's approval of exactly that call. Adding a photo and making an album change only the person's own library.

## Functions

- `photos::add` — add a photo or video; raises `photos::on-added`.
- `photos::get` — one photo: kind, file name, when taken, size, description, link.
- `photos::list` — photos, the most recently added first, or an album's.
- `photos::search` — photos by words, kind and days taken.
- `photos::albums::list` — the person's albums.
- `photos::albums::create` — make an album.
- `photos::albums::add` — put photos into an album; asks the person.
- `photos::albums::remove` — take photos out of an album; asks the person.
- `photos::libraries::list` — the libraries behind the worker, and the default.
- `photos::libraries::look` — look at one library now for photos added elsewhere, and raise their events; the watcher runs it by itself.
- `photos::on-added` — raised when a photo is added, with its ids; observe it.
- `photos::originals::get` — a photo's original file into storage; refuses (not_in_contract).
- `photos::favourites::list` — the person's favourites; refuses (not_in_contract).
- `photos::places::search` — photos taken at a place; refuses (not_in_contract).
- `photos::people::list` — the people and pets the library recognises; refuses (not_in_contract).
- `photos::memories::list` — the library's memories; refuses (not_in_contract).
- `photos::trash` — move photos to the trash, or restore them; refuses (not_in_contract).
- `photos::delete` — delete photos for good; refuses (not_in_contract).
- `photos::trash::empty` — empty the trash; refuses (not_in_contract).
- `photos::update` — change when, where, a description or favourite; refuses (not_in_contract).
- `photos::edit` — rotate or crop a photo; refuses (not_in_contract).
- `photos::albums::rename` — rename an album; refuses (not_in_contract).
- `photos::albums::delete` — delete an album; refuses (not_in_contract).
- `photos::shared-albums::join` — join a shared album by its link; refuses (not_in_contract).
- `photos::shared-albums::leave` — leave a shared album; refuses (not_in_contract).
- `photos::share` — share photos or an album with people; refuses (not_in_contract).
- `photos::partner-sharing::update` — invite a partner, or stop; refuses (not_in_contract).

## Observing events

Observe `photos::on-added` to act on each new photo (back it up, tag it, tell someone) instead of polling `photos::list`. It carries ids only, `{ event_id, library, photo_id, source, added_by, at }`: `event_id` is the same for every raise of one event, so deduplicate on it; `added_by` is the worker that called `photos::add`, as the engine named it. Read the photo with `photos::get`. `source` is `add` for `photos::add`, raised at once, or `library` for a photo added in the library some other way, found within `watchSeconds` (300) while something observes the event. An event is raised until it lands, at most `raiseAttempts` (5) times when raises may have landed; one given up is reported by its `event_id`. Not every photo gets an event (one found by a library's first look, a burst of 1,000 or more, among others the README names), and an observer away when one is raised misses it: where none may be missed, also read `photos::list` from time to time.

```ts
worker.registerFunction("myapp::on-photo", async ({ input }) => {
  await backUp(input.photo_id);
  return null;
});
worker.observe({ function_id: "photos::on-added" }, "myapp::on-photo");
```
