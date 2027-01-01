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
- Look at one photo: `photos::view` with its id answers it as a picture you can see, small and without the place or time in its file. The picture goes to the company whose model you run on and stays in this chat, so look only at photos the person's request is about, one a call. A video is refused.
- Keep albums: `photos::albums::list`, `::create`, `::add`, `::remove`. The last two take the album's title and each photo's file name as they are now (empty where there is none), since the person reads them.
- React to photos added through `photos::add` without polling: observe `photos::on-added`.

## Boundaries

- A library may show only part of itself: `partial` on a list or a search says what is left out and how the rest will be reached. Google's API, for one, sees only what this app added.
- A refusal of `photos::view` by the deployment's rules (it is open only where they name it, often only in turns the person started) is final: say so, and do not fetch the photo another way.
- What a library cannot do yet fails with `NotOffered`, naming the route planned (`why`: `not_in_api`, `needs_connect`); `photos::originals::get` (`not_in_contract`) names the library's own function that does it. Do not retry.
- The trash, deleting, editing, favourites, places, people, memories, and renaming or sharing an album are not here: look at the library's own worker, such as `google-photos`.
- `NeedsPerson` means a person signs in or connects the account first: give them `sign_in_url` when there is one.
- `LibraryUnavailable` means the library's worker is not running, a read did not answer, or photos has no settings it accepts yet (`photos::on-config-change` says why); nothing changed. Try later; if it lasts, the settings need fixing.
- `OutcomeUnknown` means a change may or may not have happened (no answer in time, a crash): look (`photos::list`, `photos::albums::list`) before sending it again. `LibraryRefused` means the library said no.
- `photos::albums::add` and `::remove` run only on the person's approval of exactly that call (`NeedsPersonApproval`), since an album may be shared; `NotAsApproved` means the album or a photo was renamed meanwhile: read it again and ask anew. `photos::add` takes no `album_id`: add the photo, then put it into the album.
- Photos of one library cannot go into another's album; an id from before a library's backend or account changed is `ForeignId`, and a cursor of another list or library `BadCursor`: list again.
- `BackendFailed` is the library failing for a reason of its own (`code`, such as `quota_exceeded`); after a change, look before sending it again. `ContractMismatch` means the library's worker is on another version than this one: it needs updating, and retrying does not help.

## Functions

- `photos::add` — add a photo or video; raises `photos::on-added`.
- `photos::get` — one photo: kind, file name, when taken, size, description, link.
- `photos::view` — one photo as a picture you can see.
- `photos::list` — photos, the most recently added first, or an album's.
- `photos::search` — photos by words, kind and days taken.
- `photos::albums::list` — the person's albums.
- `photos::albums::create` — make an album.
- `photos::albums::add` — put photos into an album; asks the person.
- `photos::albums::remove` — take photos out of an album; asks the person.
- `photos::libraries::list` — the libraries behind the worker, and the default.
- `photos::on-added` — raised when `photos::add` has added a photo, with its ids; observe it.
- `photos::originals::get` — a photo's original file into storage; refuses (not_in_contract).

## Observing events

Observe `photos::on-added` to act on each photo `photos::add` adds (back it up, tag it, tell someone). It carries ids only, `{ event_id, library, photo_id, source, added_by, at }`: `event_id` is the photo's id, so deduplicate on it; `added_by` is the worker that called `photos::add`, as the engine named it; `source` is always `add`. Read the photo with `photos::get`. It is raised once: one the engine did not take is not raised again, and a photo added in the library some other way gets none. Where no photo may be missed, also read `photos::list` from time to time.

```ts
worker.registerFunction("myapp::on-photo", async ({ input }) => {
  await backUp(input.photo_id);
  return null;
});
worker.observe({ function_id: "photos::on-added" }, "myapp::on-photo");
```
