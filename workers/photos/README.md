# photos

A person's Google Photos as functions on the engine: they pick photos and videos in Google's own page, and the worker reads what they picked, for any Google account connected through [`signalbox-connect`](../connect).

Photos is a service of the Google suite. One Google sign-in serves [Gmail](../gmail), [Google Drive](../drive), Photos and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

**Why picking.** Since 31 March 2025 Google's Photos Library API reaches only what an app uploaded itself; the scopes that read a person's whole library are gone. A person's own photos are reached through the [Picker API](https://developers.google.com/photos/picker/guides/get-started-picker): the app starts a session, the person opens its link and picks, and the app reads what was picked until the session ends. This worker is that API.

**Where it sits in iii.** iii has no photo-library layer, so this worker is it. The picked files' bytes belong to other workers, [`signalbox-media`](../media) and iii's `storage`, once connect can carry them (see [Not here](#not-here)).

## Connect an account

Whoever runs the engine sets up one Google OAuth app once (connect's README, "An OAuth app for a suite") and turns on the **Google Photos Picker API** in its Google Cloud project. A person then opens `<public_url>/connect`, ticks Photos under **Google**, presses **Connect Google** and agrees at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"photos","account":"personal"}'   # the link to open
```

Photos asks for one scope, besides Google's own for who signed in: `https://www.googleapis.com/auth/photospicker.mediaitems.readonly`, to start, read and end picking sessions and read what was picked in them.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `photos::sessions::create` | Starts picking: the link the person opens, and how often to ask whether they are done |
| `photos::sessions::get` | Whether the person has picked yet |
| `photos::media::list` | What they picked: id, photo or video, type, file name, when taken, size, and where the bytes are |
| `photos::sessions::delete` | Ends the session, and access to what was picked in it |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter photos dev
pnpm call photos::sessions::create '{"max_items":10}'        # give the person picker_link
pnpm call photos::sessions::get '{"id":"<session id>"}'      # every poll_every_seconds, until picked
pnpm call photos::media::list '{"session_id":"<session id>"}'
pnpm call photos::sessions::delete '{"id":"<session id>"}'
```

The person opens `picker_link` signed in to the same Google account. It cannot be shown in a frame; adding `/autoclose` closes the page once they press Done. Polling stops when `picked` is true or `stop_polling_after_seconds` has passed. Item ids stay the same across sessions; a `base_url` works for an hour.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Photos is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | The Picker answered with an error: 400 from `photos::media::list` while the person is still picking, 404 for a session that ended, 403 once it expired | Read its `reason` |
| `UnexpectedAnswer` | The Picker answered with something this worker cannot read | Report it |

## Permissions

Reading a session and what was picked in it shows only what the person chose to share in Google's own page, so `photos::sessions::get` and `photos::media::list` are open to agents. `photos::sessions::create` and `photos::sessions::delete` are marked writes and need approval: nothing in the library changes, but one makes a session on Google's side, which Google limits per person, and the other deletes one.

## Not here

- **The bytes of a picked item.** `base_url` answers only with the account's token, and connect answers with parsed JSON or text, never bytes, from one origin (`photospicker.googleapis.com`), while the bytes are on `lh3.googleusercontent.com`. Until connect carries binary answers from that origin, nothing here hands a photo or video to the media or storage worker.
- **The Library API** (albums, uploads, and what the app itself created) is on another origin, `photoslibrary.googleapis.com`, which needs a second Google service in connect. Its methods are dropped: generated, never called; not carried over (no generated-tool importer is planned) — add by hand when wanted. Since 2025 it reaches only what this app uploads, so it adds nothing for reading a person's photos.

## Proving it without a Google account

`live/fake.ts` is an in-memory Picker for the stand-in in [`google-suite`](../../packages/google-suite#proving-a-google-worker-without-a-google-account): a new session waits for the person, and the second time it is read the person has picked one photo and one video.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Photos in the Google suite: the Picker's address and scope |
| `src/contracts.ts` | The contracts and the shapes of a session and a picked item |
| `src/picker.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect |
| `live/fake.ts` | The Picker faked for a proof on a local engine |
