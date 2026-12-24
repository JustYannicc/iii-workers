# photos

One photo library for every caller: a phone's camera roll, a computer, a screenshot tool or an automation adds a photo with `photos::add`, and finds it again with `photos::list` and `photos::search`, whatever library is behind it. Which library a call goes to is this worker's setting, never something a caller knows. [`google-photos`](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-photos) is the first library behind it; another (a self-hosted one, a second Google account) is another entry in the settings.

**Why a layer.** Nothing in iii holds photos. Checked in [iii-hq/workers](https://github.com/iii-hq/workers) and the registry: `storage` keeps objects by key with no photo, album or date; `image-resize` downscales an image; `document`, `pdf` and `voice` read other things; `browser` drives pages. No worker in the repository or the registry is named for photos, albums or a gallery. So this worker is the layer, in the shape iii's own `judge` and `llm-router` use: a hub that forwards each call to a backend worker, which a new library joins without changing the hub.

## Install

```sh
iii call compose::add worker=photos worker=google-photos worker=connect
```

`photos` routes to a library worker; `google-photos` is the first, and it reaches Google through `connect`, where a person connects their Google account.

Update `photos` and `google-photos` together, with their callers stopped. While only one is updated, calls to that library fail with `ContractMismatch`; an older `photos` that still runs trusts the version it read for up to a minute, and in that minute a photo added with an `album_id` lands in the library but not in the album.

## Quickstart

```sh
iii call photos::libraries::list
# { "default": "google-photos", "libraries": [ { "name": "google-photos", "backend": "google-photos", "account": null } ], "next_cursor": null }

iii call photos::list --json '{"limit":5}'
# { "photos": [ { "id": "google-photos:google-photos:-:AF1Qip…", "type": "PHOTO", … } ], "next_cursor": "eyJ…", "partial": { "reason": "…", "route": "…" } }

iii call photos::list --json '{"limit":5,"cursor":"eyJ…"}'
# { "photos": [ … ], "next_cursor": null, "partial": { … } }
```

`photos::add` takes the file inline as base64, or as an object in iii's `storage`: `{"file":{"bucket":"media","key":"uploads/IMG_0001.jpg"},"filename":"IMG_0001.jpg"}`.

## Configuration

Entry `default-photos` in the default Compose namespace (`photos` when started directly), changed with `configuration::set` while the worker runs. The settings are refused unless `default` is one of `libraries`. Until settings it accepts are read (a start waits up to 10 seconds for them), calls answer `LibraryUnavailable` rather than go to a library on the defaults. The configuration worker cannot check that rule or the library names, so it stores what photos refuses: then photos keeps running on the settings it had, and after a restart answers `LibraryUnavailable` until they are fixed; `photos::on-config-change` failures say why.

| Setting | Default | For |
| --- | --- | --- |
| `libraries` | `{"google-photos": {"backend": "google-photos"}}` | Each library by name: the worker behind it (`backend`) and, optionally, its `account` |
| `default` | `google-photos` | The library a call goes to when it names none |
| `callSeconds` | 18 | How long a call waits for a library; with the version check and the few seconds `photos::add` then takes to announce and record a photo, keep it under 20 so an add answers within the 30 seconds a caller waits by default |
| `watchSeconds` | 300 | How often libraries are looked at for photos added elsewhere, while something observes `photos::on-added`; 0 turns it off |
| `raiseAttempts` | 5 | How many times one `photos::on-added` event is raised when each raise may have landed, before it is given up and reported (`gave_up`); a raise the engine refused is not counted |
| `maxDue` | 1000 | The most events that wait to be raised for one library: a look takes in what there is room for, oldest first, and holds its place above the rest (`due_full`); `photos::add` raises once without waiting there |

Two Google accounts are two entries with the same backend:

```json
{
  "id": "photos",
  "value": {
    "default": "family",
    "libraries": {
      "family": { "backend": "google-photos", "account": "personal" },
      "work": { "backend": "google-photos", "account": "work" }
    }
  }
}
```

## Functions

| Through the layer (10) | Through another route (16) | Not possible (0) |
| --- | --- | --- |
| `photos::add`: adds a photo or video (base64, or an object in iii's `storage`), with when and where it was taken and a description; raises `photos::on-added` |  |  |
| `photos::get`: one photo: kind, file name, when taken, size, description, link |  |  |
| `photos::list`: photos, the most recently added first, or those of one album |  |  |
| `photos::search`: photos by words, kind and days taken |  |  |
| `photos::albums::list`: albums |  |  |
| `photos::albums::create`: makes an album |  |  |
| `photos::albums::add`: puts photos into an album, on the person's approval of exactly that call |  |  |
| `photos::albums::remove`: takes photos out of an album, on the person's approval of exactly that call |  |  |
| `photos::libraries::list`: the libraries the settings route to, and the default |  |  |
| `photos::libraries::look`: looks at one library now for photos added elsewhere, and raises their events |  |  |
|  | `photos::originals::get`: a photo's original file; refuses, naming a library's own (`google-photos::media::download`) |  |
|  | `photos::favourites::list`: favourites as a read; refuses, naming a library's own pages |  |
|  | `photos::places::search`: photos by the place they were taken; refuses, naming a library's own pages |  |
|  | `photos::people::list`: the faces, people and pets a library recognises; refuses, naming a library's own (`google-photos::people::list`) |  |
|  | `photos::memories::list`: memories; refuses, naming a library's own (`google-photos::memories::list`) |  |
|  | `photos::trash`: move photos to the trash, or restore them; refuses, naming a library's own (`google-photos::library::trash`) |  |
|  | `photos::delete`: delete photos for good; refuses, naming a library's own pages |  |
|  | `photos::trash::empty`: empty the trash; refuses, naming a library's own pages |  |
|  | `photos::update`: a photo's date, place, description or favourite; refuses, naming a library's own (`google-photos::library::update`) |  |
|  | `photos::edit`: rotate or crop a photo; refuses, naming a library's own (`google-photos::library::edit`) |  |
|  | `photos::albums::rename`: rename an album; refuses, naming a library's own (`google-photos::my-albums::update`) |  |
|  | `photos::albums::delete`: delete an album; refuses, naming a library's own (`google-photos::albums::delete`) |  |
|  | `photos::shared-albums::join`: join an album shared with the person, on the person's approval; refuses, naming a library's own (`google-photos::shared-albums::join`) |  |
|  | `photos::shared-albums::leave`: leave a shared album, on the person's approval; refuses, naming a library's own (`google-photos::shared-albums::leave`) |  |
|  | `photos::share`: share photos or an album with people, on the person's approval; refuses, naming a library's own (`google-photos::sharing::share`) |  |
|  | `photos::partner-sharing::update`: invite a partner, or stop, on the person's approval; refuses, naming a library's own (`google-photos::settings::update`) |  |

The layer offers what every library has. What the backend contract does not carry has a layer function with the contract it will keep, which refuses with `NotOffered` (`not_in_contract`) naming a library's own function or pages, so a caller's code does not change the day it is carried. **Events:** `photos::on-added`, raised when a photo is added, through `photos::add` or in the library some other way.

**Ids** are `<library>:<backend>:<account>:<the backend's own id>`, the account `-` for the backend's default, such as `google-photos:google-photos:-:AF1Qip…`. Pass them back to any `photos::*` function and the call goes to the library they came from. Two libraries, two accounts or two backends never give the same id, and an id is refused with `ForeignId` once its library has another backend or account than the one that gave it out: give a library a new name rather than change its backend or account under the same one. A call that takes no id goes to the library it names (`library`), else the default.

**Lists page.** Every list (`photos::list`, `photos::search`, `photos::albums::list`, `photos::libraries::list`) takes `limit` (up to 100; 50, or 100 for the libraries, when left out) and answers `next_cursor`, null on the last page; pass it back as `cursor`, with the same other arguments, to read on. A cursor is opaque and goes on only with the list, library and album that began it (else `BadCursor`).

`partial` on a list, a search or the albums says when a library shows only part of itself, and how the rest will be reached. Google's Library API, for one, sees only what the same app added (see [`google-photos`](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-photos)).

## Observing events

`photos::on-added` carries ids, never what a photo shows or is called: `{ event_id, library, photo_id, source, added_by, at }`. Read the photo with `photos::get`.

- **`event_id`** is the same for every raise of one event, in every copy of the worker: the photo's id, as a photo is added once. Deduplicate on it.
- **`source`** is `add` for a photo added through `photos::add`, raised as soon as the library has it, and `library` for one added in the library some other way (a phone backing up, the library's own app).
- **`added_by`** is the worker that called `photos::add`, as the engine names the call's caller, never a field a caller fills in; null for a photo found in the library, or when the engine named no caller.

Only this worker can raise the event: the engine refuses a private function's call from any other.

**How photos added elsewhere are found.** Every `watchSeconds` (300 by default; 0 turns it off, rounded up to whole minutes), and only while something observes `photos::on-added` (the engine's `engine::functions::info` counts observers), the watcher runs `photos::libraries::look` on each library:

- **Reading.** It reads the library's most recently added photos, page after page, until it has reached one of the five newest on its last look and a page ends in one it listed (it keeps the last 2,000 it listed). It reads whole pages until it has 1,000 photos, or 30 pages when a library's pages come shorter than the 100 asked for: its reach.
- **What is new.** It puts on the due list the photos it never listed above the last one it did, that `photos::add` has not raised. Photos below it were added earlier and only came up because newer ones were deleted. Photos it listed that come up higher were restored from the trash.
- **First look.** The first look at a library records what is there and raises nothing for it (`starting_point`).
- **Unsure looks.** A look that reaches none it listed within its reach cannot tell a burst from everything it knew being deleted: it takes what it read as its new starting point and says so (`starting_point`), with a warning. A look that stops at its reach with more to read warns that it may have taken some as seen.
- **Emptied libraries.** A full read that finds the library empty notes it, so the next photo is new while one it listed that comes back from the trash is not.

**How an event is raised.** Each event waits on the library's due list in iii's `state` (scope `photos`, a key per library, backend and account) until a raise lands. The record is shared by every copy of the worker, and written by compare-and-set.

- **Counted before it is sent.** Due events are raised in batches of 25: a compare-and-set counts a raise of each and marks it out, they are sent together, then another records how each ended. A restart, or a second copy, sees the same count, and two copies raising at once both count. When the state worker cannot be reached, the look says `record_failed` and what it raised stays due.
- **Refused raises.** A raise the engine refused (`function_not_found`, `FORBIDDEN`) never landed: its count is given back, and it stays due without bound.
- **Raises that may have landed.** One that timed out (after 20 seconds), was interrupted, or landed and could not be recorded keeps its count. At `raiseAttempts` (5) the event is given up by the next look: off the due list for good, its photo recorded as seen, its `event_id` in the look's `given_up` (`gave_up`). Never while one of its raises is out, since a refusal would still give that count back, unless the copy that sent it stopped: its last raise was counted 10 minutes ago or more.
- **A full due list.** The due list never passes `maxDue` (1,000). A look takes in as many new photos as there is room for, oldest first, and holds its place above the newer ones (`due_full`): it leaves them out of what it lists, so a look finds them once the list drains. It never takes a new starting point while the list is full. `photos::add` never puts an event on a full list: it raises it once (`due_full` on its wide event), and if that did not land, the first look after the list drains finds the photo, since the looks held their place, and raises it as any due event: that one raise of the add's is not counted (unless its reach or more came meanwhile).
- **Through the engine.** Every raise goes through the engine (`dispatch: "remote"`), so an answer means the engine took it and tells observers itself.
- **`photos::add`.** It puts its event on the due list and raises it as any due event, within 3 seconds. One that did not land stays due, and the watcher's next look raises it, even before its first look at the library. One a look put on the list first keeps the raises counted for it.
- **Codes.** Every look says how it ended in `code`, on its answer and its wide event: `starting_point`, `due_full`, `raise_failed`, `gave_up` or `record_failed`. `photos::add` says what became of its event on its wide event: `raised`, `due`, `due_full`, `timed_out` or `record_failed`.

**What can be missed.** Looking finds most photos, not all. Some are taken as seen without an event:

- those a library's first look finds;
- those added before a new starting point (a look's reach or more between looks, or while the due list was full);
- events still due when a library's backend or account changes in the settings: the library starts afresh with a record of its own;
- those below a photo among the five newest that was restored from the trash, read past;
- one added and deleted between two looks;
- what a library that shows only part of itself never shows (Google's API sees only what this app added);
- an event given up, which is reported by its `event_id`.

A restored photo older than any look reached (or forgotten past the last 2,000) cannot be told from a new one, and is raised. The first look after a pause (no observer, or `watchSeconds` 0) raises what was added meanwhile, within its reach. Two entries in `libraries` with the same backend and account are one library seen twice: each raises its photos under its own name.

The engine tells each observer of each raise once and does not retry one that fails or is away. An observer that must not miss a photo also reads `photos::list` from time to time.

```ts
worker.registerFunction("myapp::on-photo", async ({ input }) => {
  await backUp(input.event_id, input.photo_id);
  return null;
});
worker.observe({ function_id: "photos::on-added" }, "myapp::on-photo");
```

An observer that fails does not undo the add.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `NotOffered` | The library cannot do this yet, or the layer does not carry it: `capability`, the `route` planned, and `why` (`not_in_api`, `needs_connect`, `not_in_contract`) | Tell the person the route, or use another library |
| `NeedsPerson` | A person has to sign in or connect the account first | Give them `sign_in_url` when there is one |
| `NotFound` | No such photo or album in that library | Check the id |
| `LibraryRefused` | The library said no; nothing changed | Read `reason` |
| `OutcomeUnknown` | A change that may or may not have happened: no answer in time, a crash, an answer that did not fit | Look before sending it again |
| `LibraryUnavailable` | The library's worker is not running, a read did not answer in time, or photos has no settings it accepts yet (`photos::on-config-change` says why); nothing changed | Try again later; if it lasts, fix the settings |
| `BackendFailed` | The library failed for a reason of its own: `code` (such as `quota_exceeded`), `reason`, maybe `sign_in_url`; a read the engine ended in a way the others do not name comes so too, with the engine's code | Read `code`; after a change, look before sending it again |
| `ContractMismatch` | The library's backend speaks another version of the backend contract (`speaks`, null for none) than the layer (`expected`); it is not called | Update the backend or the layer so the two match |
| `NeedsPersonApproval` | The person has not allowed exactly this call (`photos::albums::add`, `::remove`) | Ask them; the approval gate shows them the call |
| `NotAsApproved` | The album or a photo is not called what the call says; nothing changed | Read it again, then ask with what it says now |
| `UnknownLibrary` | The library named, or an id's library, is not in the settings | `photos::libraries::list` |
| `ForeignId` | The id was given out when its library had another backend or account | List again for the library's current ids |
| `MixedLibraries` | An album of one library with photos, or a library named, of another | Start with the album's library; a photo gets there with `photos::add` |
| `BadCursor` | The cursor is not this list's, continues another library or album, or the library has changed backend or account since | Start the list again |

## The backend contract

A library is a worker that serves nine functions under `<worker>::photos::`, built with `backend("<worker>")` from `photos/backend` and implemented over its service, the way a `judge-<x>` worker serves `judge-<x>::evaluate`. The `photos::` part under a library worker's name is kept for this contract alone, so its own functions never collide with it. The layer calls `<worker>::photos::<verb>` for the library its settings route a call to; nothing registers with the layer, and a library that is not running is `LibraryUnavailable` until it is. Each function is marked `internal`, so the engine's default listings show callers `photos::*`; `internal` only hides them, so a backend's own permissions decide who else may call them.

**Version.** The contract is `photos-backend/2`. A backend answers `<worker>::photos::version` with `{"contract": "photos-backend", "version": 2}`; the layer asks before it calls a backend (in a quarter of `callSeconds`, at most 2 seconds; a backend that speaks its version is not asked again for a minute, one that does not is asked on every call) and calls only one that speaks its own version. One that speaks another, or serves no version, is `ContractMismatch` and never called. An addition a backend may ignore (a new optional field, a new function) keeps the version; anything else raises it.

| Function | Input | Output |
| --- | --- | --- |
| `<worker>::photos::version` | `{}` | `{ contract, version }` |
| `<worker>::photos::add` | `account?`, `file` (`{base64, content_type}` or `{bucket, key}`), `filename`, `taken_at?`, `location?`, `description?` | a photo |
| `<worker>::photos::get` | `account?`, `id` | a photo |
| `<worker>::photos::list` | `account?`, `album_id?`, `limit?`, `cursor?` | `{ photos, next_cursor, partial }` |
| `<worker>::photos::search` | `account?`, `text?`, `type?`, `from?`, `to?`, `limit?`, `cursor?` | `{ photos, next_cursor, partial }` |
| `<worker>::photos::albums::list` | `account?`, `limit?`, `cursor?` | `{ albums, next_cursor, partial }` |
| `<worker>::photos::albums::create` | `account?`, `title` | an album |
| `<worker>::photos::albums::add`, `<worker>::photos::albums::remove` | `account?`, `album_id`, `album_title`, `photos` (1 to 50 of `{ id, filename }`) | `{ count }` |

- **A photo** is `{ id, filename, mime_type, type (PHOTO, VIDEO, UNKNOWN), taken_at, width, height, description, link }`, every field but `id` and `type` nullable; **an album** is `{ id, title, item_count, link }`. Ids are the backend's own, letters, digits, `-` and `_`, up to 512; the layer adds the library, backend and account.
- **`account`** is the one the library's entry in the settings names (lowercase letters, digits and `-`, up to 32); left out, the backend's default.
- **Lists** are the most recently added first, up to `limit` (1 to 100; the layer always sends it), paged by `cursor`: the backend's own `next_cursor` of the page before (up to 2048 printable ASCII characters with no space, quote or backslash; null on the last page), which the layer keeps inside its own and never shows. A cursor must keep its place, so a photo added or deleted while the pages are read neither repeats nor drops one: the layer's watcher reads lists to find new photos.
- **A change to an album** may be seen by whoever shares it, so the layer asks the person first and the backend asks nobody again. Its two handlers start with `yield* fromLayer()` (`photos/layer-only`), which refuses every caller but the `photos` worker, then compare `album_title` and each `filename` (empty where there is none) with what the library says now, and fail with `NotAsApproved`, changing nothing, when one differs.
- **`taken_at`** is RFC 3339 with its offset; **`from` and `to`** are days in the library's own time zone; a search with nothing given answers like a list.
- **Failures** a backend answers with: `NotOffered`, `NeedsPerson`, `NotFound`, `LibraryRefused`, `LibraryUnavailable`, `OutcomeUnknown`, and for anything else `BackendFailed` with a `code` of its own (`^[a-z][a-z0-9_]{0,63}$`, such as `quota_exceeded`; a code outside that pattern makes the failure unreadable), which the layer passes on as it came. What a library cannot do yet is `NotOffered` with its route, never an empty answer; an answer that covers part of the library says so in `partial`; a change its service may have made is `OutcomeUnknown`.
- **The engine's codes** become these too: a backend that is not running is `LibraryUnavailable`; one refusing the layer's input (`invalid_input`, most likely another version) or a rule saying no is `LibraryRefused`; rules the engine could not read, or a read that timed out, `LibraryUnavailable`; for a change, every code but those that stop a call before it runs (not running, refused input, not allowed, rules unreadable) is `OutcomeUnknown`; any other code on a read is `BackendFailed` with that code.
- **Bytes** come inline (base64, up to 10 MiB, the size an engine call carries comfortably) or as an object in iii's `storage`, which the backend reads with `storage::getObject`.

**A backend in another language.** Any iii worker can be a library: register the nine functions above, each with `metadata: {"internal": true}`, take their inputs and answer successes as plain JSON in the shapes above, and answer `{"contract":"photos-backend","version":2}` from `version`. In those shapes:

- `partial` is `null`, or `{"reason": "…", "route": "…"}` when the answer covers part of the library;
- `next_cursor` is a string, or `null` on the last page;
- `type` in a photo is `PHOTO`, `VIDEO` or `UNKNOWN`, and in a search `PHOTO` or `VIDEO`;
- `location` is `{"latitude": …, "longitude": …, "name"?: "…"}`;
- `file` is `{"base64": "…", "content_type": "image/…" or "video/…"}` or `{"bucket": "…", "key": "…"}`;
- a field shown nullable is sent as `null`, never left out; inputs ending in `?` may be absent.

The request and response formats `src/backend.ts` declares say the same as JSON Schema, and a running library shows them in `engine::functions::info`. To fail with one of the contract's failures, fail the invocation with a message that is exactly this JSON on one line, starting `{"iii-effect":1,`, with `origin` the id of the function that was called:

```text
{"iii-effect":1,"origin":"example::photos::get","failure":{"_tag":"BackendFailed","code":"quota_exceeded","reason":"too many reads today"}}
```

`_tag` is one of `NotOffered` (`capability`, `route`, `why`: `not_in_api` or `needs_connect`), `NeedsPerson` (`reason`, optional `sign_in_url`), `NotFound` or, from a change to an album, `NotAsApproved` (each `id`, the backend's own; `what`: `photo` or `album`), `LibraryRefused`, `LibraryUnavailable` or `OutcomeUnknown` (each `reason`), or `BackendFailed` (`code`, `reason`, optional `sign_in_url`). A failure in no such message reaches the layer with the code its SDK gives it (`invocation_failed` from the Node SDK): on a read `BackendFailed` with that code, on a change `OutcomeUnknown`.

## Permissions

Reading a person's photos shows their content, so `photos::get`, `::list`, `::search` and `::albums::list` need approval, as does adding a photo. `photos::albums::add` and `::remove` run only on the person's approval of exactly that call, once, since a library does not say whether an album is shared (`onBehalf: "sends"`): put them in the deployment's approval-gate `always_ask`. `photos::add` puts a photo into the library and names no album: it refuses `album_id`. What the person set up at the service itself still applies to it, as to any photo: Google Photos can have [an album that adds photos of chosen people by itself](https://support.google.com/photos/answer/6128849), or [share with a partner](https://support.google.com/photos/answer/7378858), and this worker sees neither setting. `photos::libraries::list` reads only settings and is open. `photos::on-added` is private: the engine lets only this worker call it, and the permissions deny it besides. `photos::libraries::look` raises events others act on, so it needs approval like a change. `photos::share`, `photos::partner-sharing::update` and `photos::shared-albums::join` and `::leave` reach other people as the person: they are marked `onBehalf: "sends"` and go in the deployment's approval-gate `always_ask`; today they refuse before asking, and their `::describe` functions, which change nothing, are open. Every other write changes only the person's own library or this worker's record (`onBehalf: "nobody_else"`). The settings hook is denied to agents.

## Run

```sh
pnpm --filter photos dev
pnpm --filter photos test
```

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | The layer's functions, which callers import |
| `src/backend.ts`, `src/shapes.ts` | The backend contract and the shapes and failures layer and libraries share |
| `src/route.ts`, `src/handlers.ts`, `src/settings.ts` | Routing, the handlers, the settings |
| `src/ids.ts`, `src/versions.ts` | The ids and cursors the layer gives out; which version of the contract a backend speaks |
| `src/parts.ts`, `src/planned-contracts.ts`, `src/planned.ts` | What the contracts share; what the backend contract does not carry, and its refusals |
| `src/member-contracts.ts`, `src/members.ts` | Putting photos into an album and taking them out, with the lines the person reads |
| `src/layer-only.ts` | What a library uses to answer the layer alone |
| `src/watch.ts`, `src/look.ts` | When to look for photos added elsewhere; one look at a library |
| `src/due.ts`, `src/watch-record.ts` | How an event is raised: the due list and its counts; what is kept of each library in iii's `state` |
| `tests/` | The layer against an in-memory library served under the backend contract |
