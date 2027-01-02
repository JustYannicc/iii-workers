# capture

Keep each original thought as an immutable record. A person can read recent text and ask for a voice recording to be transcribed from the Capture page. Client devices can retry a save without creating a second item.

## Install

```sh
iii call compose::add worker=capture
```

Use the stock state worker with private namespaces and durable compare-and-set, and the storage worker with a persistent local bucket and signed PUT and GET enabled. The optional voice worker is needed only for transcription. Run Capture under its own name: a copy named otherwise can't reach the index, and answers `unavailable`.

Engine calls work without the device listener. To use the listener with Tailscale Serve, run the bundle on the same host as the proxy. A registry bundle runs in a VM by default, where loopback belongs to the guest. Install Node on the host, leave the working directory at the bundle root and replace the container’s VM scripts in `worker-compose.yaml`. Merge these settings into its environment.

```yaml
scripts:
  run: node dist/index.js
environment:
  CAPTURE_ALLOWED_LOGIN: ${CAPTURE_ALLOWED_LOGIN:-}
  CAPTURE_PORT: "8765"
  CAPTURE_DATA_DIR: ${HOME}/.local/share/iii/capture
  CAPTURE_BUCKET: files
```

Set `CAPTURE_ALLOWED_LOGIN` in the environment Compose reads. Leaving it empty keeps the listener off. For the TCP example above, point private Tailscale Serve at `127.0.0.1:8765`. Check [who can reach the listener](#who-can-reach-the-listener) before enabling it. Back up state and storage together. The worker’s data directory holds temporary files only.

## Quickstart

```sh
iii call capture::status
```

This reports the protocol version and speech function name. It does not start a model or prove that one is running. Open Capture in the console to see the newest 100 records, and older ones 50 at a time. A device can submit an original once its private listener is configured.

## Configuration

**Stored originals (MiB)** (`maxStoredMib`) defaults to 65,536 MiB (64 GiB). It counts the UTF-8 text, quotes and WAV bytes of every indexed original. Samples, titles, transcripts, temporary files and storage overhead need additional space. Lowering the limit keeps all existing captures. Until the first settings read or when a new capture would exceed the limit, the listener returns 503 and `capture::put` returns `unavailable`. Reads and identical retries still work. Run a single Capture writer per index so device and console saves share the same capacity check.

The Captures page warns you at 90% and shows when storage is full. If `notify` delivers to your device, Capture also warns you after a save at or above 90% and separately when a new note won’t fit. Each warning goes out at most once per week, starting Monday at midnight UTC. Raise **Stored originals (MiB)** in Capture’s settings. Notes that don’t fit wait on your device until then. To check the limit and the bytes used, call `capture::status` with `includeStorage: true`. This reads the index once without fetching any notes or recordings.

**Transcribe new recordings automatically** (`transcribeNewRecordings`) is off by default. Turn it on to queue recordings when first saved. Changing the setting never queues older notes, even on an identical upload retry. Turning it off leaves existing requests in the queue. Voice uses the backend configured at the time of each attempt, which may send the audio to a remote provider.

Open a recording and select **Transcribe with Voice** to queue it manually. While Voice, its speech model or the provider behind it is missing, away or switched off, the page shows **Waiting for the speech model**. Capture checks again on startup, new requests and after one idle minute. It processes the backlog one file at a time. Closing the page preserves requests. **Cancel transcription** stops future retries and discards a late answer. It cannot recall audio already sent. A crashed attempt can take seven minutes to become eligible again.

Voice takes at most 10 MiB per call. Capture sends a larger recording in pieces of that size, about five and a half minutes each at 16 kHz mono, cut at a quiet moment, and joins the answers. It holds the whole recording in memory meanwhile, up to 256 MiB, one recording at a time. A failed piece starts the recording over on the next attempt. A missing model costs no attempts. After three unsuccessful attempts to read, transcribe or store a result, the page shows the reason and **Retry transcription**. An empty answer counts as unsuccessful. The first nonblank transcript stays separate from the original.

**Transcript clean-up model** (`cleanupModel`) defaults to off. When set, each new transcript goes to that chat model through iii's router, with **Transcript clean-up instructions** (`cleanupInstructions`) and the active words of iii's `dictionary` worker, if it is installed. **The whole transcript and those words leave for the model's provider.** The recording doesn't. Router traces can hold both, even with payload tracing off on this worker. The transcript is shown as heard until the clean one is ready, and what was heard is kept beside it. Long transcripts go in stretches of up to 600 words, cut after a sentence where possible. An answer that is much shorter or longer than what was said, or was cut off, isn't used, and that stretch stays as heard. If the model can't be reached, Capture waits 5 minutes, then three times longer each time, up to a day, and gives up after eight tries. If the model's usage limit is reached, it waits until the limit resets, or an hour at a time when nobody says when that is. That costs no try, unless the limit was reached in the middle of a long transcript. Choosing another model starts at once. The capture's page and `cleanupLimitedUntil` in `capture::get` say how long it waits. Only transcripts made while a model is set are cleaned. Turning it off keeps waiting ones waiting.

**Word times.** When Voice's recognizer times what it heard, Capture keeps a start and an end for every word of the shown transcript, for apps that highlight the word being played. Words that clean-up changed share the time between the words around them, so their times are estimates.

**Capture title model** (`titleModel`) defaults to off. When enabled, a background job titles notes saved while a model is selected. **Also title older notes** (`titleOlderNotes`) defaults to off. Turn it on to include existing untitled notes and notes saved while generation was off. Device timestamps never grant permission. It sends at most 600 UTF-16 code units from the beginning and end of the text and any available transcript to the selected model through iii’s router. It sends no audio or capture id for titling. A note of one line with up to 39 characters is its own title and isn’t sent. The model provider receives the excerpt. Router traces can contain both the excerpt and the generated title, even with payload tracing off on this worker. Choose a model only when that is acceptable.

**A note that may hold a password, a code or a key is never sent for a title.** Capture looks for words such as password, PIN or API key in several languages, for a code followed by digits, for twelve or more digits in a row and for words that mix letters, digits and signs the way keys do. Links with an id in them often look like that too. It looks at the beginning and the end of a very long note, up to 4,000 characters each. It can’t recognize a secret made of plain words that nothing announces, such as a list of recovery words on its own. The check is for titles only: transcript clean-up sends whole transcripts.

Saving works while the model is unavailable. The first line or a voice label stands in until a title is saved. A new transcript replaces a caption-only title. The job resumes on startup, new saves and setting changes, and retries pending work after 15 idle minutes. A note is tried twice at most. Each request is counted before it goes out, so one that a crash or a restart cut short counts too, as do an empty, refused, cut off or late answer and a title that couldn’t be saved. After that the first line stays the title. A new transcript gets a fresh budget. Only a request that no model answered, because of an outage, a usage limit or a missing sign-in, doesn’t count. The next one waits 15 minutes, doubling up to 24 hours, or until a usage limit resets when the provider says when. After eight of them, about 32 hours of an outage, Capture gives up on the note. Changing the model or older-note setting can clear the delay once per note in a rolling hour. The limit of two tries still applies. Long titles are shortened locally at grapheme boundaries. Turning the setting off stops new generations and keeps existing titles.

`CAPTURE_BUCKET` selects a persistent storage bucket, default `files`. Keep it stable for the lifetime of the index.

### Who can reach the listener

The device listener stays off when `CAPTURE_ALLOWED_LOGIN` is missing or blank. It accepts exactly one `Tailscale-User-Login` header matching that login, ignoring case and surrounding whitespace. Use private Tailscale Serve HTTPS on the tailnet only. Serve removes incoming identity headers and supplies the connecting user’s login. Tagged devices and Funnel requests get no user login and Capture returns 403. Never publish Capture through Funnel.

**Anyone who can connect directly to the listener can supply the login header.** Restrict access to the backend as well as the HTTPS endpoint. Mount Serve at `/` on a dedicated HTTPS port so it preserves the `/v1/...` paths.

- **TCP (default).** Capture listens on `127.0.0.1` at `CAPTURE_PORT`. Other local users and containers sharing the host network can reach that port. With Tailscale userspace networking, connections to the node’s tailnet address can also be forwarded to the same loopback port. Keep the backend port out of tailnet grants and allow only the Serve HTTPS port.
- **Unix socket (optional).** Set `CAPTURE_SOCKET` to a short absolute path such as `/run/capture/devices.sock`. This selects the socket even when `CAPTURE_PORT` is set. A failed start never falls back to TCP. Configure Serve with a Unix socket target such as `unix:/run/capture/devices.sock`. The proxy must be able to traverse the directory and connect to the socket.

Create a dedicated local directory that supports hard links, owned by the worker’s user and writable only by that user. Keep the directory path to 80 bytes or fewer for portability. The socket defaults to mode `0600`. Set `CAPTURE_SOCKET_MODE` to three or four octal digits up to `0777` to change it. Restrict directory traversal to trusted users too, since socket permissions vary by platform. Treat the worker’s user, root and every process allowed to connect as trusted.

**Stop the old listener before starting a replacement.** If the socket accepts a connection, the probe is inconclusive or the path holds a different file type, startup stops. Capture replaces a socket only if its user owns it, the connection is refused and the device and inode still match. Two rare cases can make a live socket look stale. On macOS a full connection queue can cause a refusal. A filesystem can also reuse the same inode between checks.

Reserve names beginning with `.cap-t` and `.cap-g` in this directory for temporary sockets. Capture cleans up abandoned temporary sockets on startup and removes its own socket on shutdown.

### Keys for devices

Each device can have a key of its own, which you can take back alone. It comes on top of the login. Off by default. Set these in the worker's environment. They are no settings, because every program on the engine could change one.

| Variable | What it does |
| --- | --- |
| `CAPTURE_KEY_ADDRESS` | The listener's address as devices know it, `https://` and without a path, such as `https://capture.example.com:8443`. Devices sign it, so a signature for another server is worth nothing here |
| `CAPTURE_KEY_FILE` | The list of devices, a SQLite file at an absolute path. It holds public keys, names and dates, and the hash of a waiting code. The worker creates it with mode 0600 in a folder of its own with mode 0700, and doesn't start when either is open to others |
| `CAPTURE_KEY_REQUIRED` | `yes` refuses devices without a key. `no`, the default, lets them in with the login alone |
| `CAPTURE_KEY_EXEMPT` | Tailnet addresses, separated by commas, that need no key when one is required. Single addresses only |

**Let a device in** with a code. On the machine the worker runs on, as its user, with the same variables set:

```sh
node dist/index.js keys new --reads   # an app that shows captures
node dist/index.js keys new           # an app that only puts them in
```

Give a device that only sends the second kind: whoever gets at its key can't read a single capture with it. To change what a device may, let it in again with the other kind of code. Devices let in before there were two kinds go on reading. This prints a code that works once, for ten minutes, and only into a terminal. Type it into the app. To hand the code on without showing it, name the device's address. Such a code counts only when it comes from there, and may go into a pipe:

```sh
node dist/index.js keys new --reads --for 192.0.2.7
```

Then compare: `keys list` shows each device with a short fingerprint of its key and what it may, and the app shows the same one. Capture also sends you a notice for every new device through the `notify` worker, with the device's name. If that isn't there, it says so in its log and tries again every five minutes.

**Take one off** with `keys remove 2`. Its next request is refused, and running transfers end within about a second. A recording that had arrived whole by then is still kept. That key never comes back. The device makes a new one for a new code. While `CAPTURE_KEY_REQUIRED` isn't `yes`, the login alone is still enough, and the command says so.

**Keep the list out of backups and snapshots.** An older copy put back would let a device in again that was taken off since. A restored server then has no keys, and every device is let in anew with a new code. Don't move or replace the file while the worker runs: nobody with a key gets in then until it starts again.

No function on the engine makes a code or shows the list.

`CAPTURE_KEY_EXEMPT` and `--for` trust the `X-Forwarded-For` header. Tailscale Serve writes it from the connection and drops one the caller sent. Don't use them behind a proxy that passes the caller's own on. Capture doesn't check who connects to it, on a Unix socket either: there the folder's permissions decide.

Turn the requirement on when every device has a key. Until then a device whose key only puts captures in could leave the key away and read with the login alone, and so could one at an exempt address. An app that is refused keeps its captures and sends them later. [WIRE.md](WIRE.md#keys) has the requests, for whoever writes an app.

### Disk and download limits

Set `CAPTURE_DATA_DIR` to a private, disk-backed directory writable by the worker. The default is `data/capture` under its working directory. With the device listener enabled, startup creates the directory if needed and verifies a private file can be opened, unlinked and written. An existing directory must belong to the worker and have mode 0700. A failed check stops startup without falling back to system temporary storage. Device detail and legacy history keep up to 2 MiB of encoded JSON in memory. Larger responses need temporary space for the complete JSON. If the directory is unavailable or full after startup, history and detail responses larger than 2 MiB return 503 and smaller responses still work. The worker unlinks each file before writing any content and closes it when the transfer ends. Keep this directory off memory-backed filesystems.

A device recording needs up to 256 MiB of temporary disk space while it arrives and transfers to storage. By default it uses `CAPTURE_DATA_DIR`. Set `CAPTURE_SPOOL_DIR` only to use a separate disk-backed folder with the same ownership and permissions. Each file is unlinked before the first write and closed when the upload ends. If the folder is unavailable or full, the listener answers 503 so the device can retry. Text uploads do not use this folder.

The listener counts active WAV and JSON downloads over 256 KiB together, including responses still being prepared. It counts the entire WAV or encoded JSON, whether held in memory or on disk. A request that would exceed either limit gets 503 before any content is sent. Saves, previews and histories up to 256 KiB do not use this budget. Set these positive integers at worker startup.

| Setting | Default | What it limits |
| --- | --- | --- |
| `CAPTURE_MAX_DOWNLOADS` | 6 | Simultaneous large downloads |
| `CAPTURE_MAX_DOWNLOAD_BYTES` | 536870912 (512 MiB) | Combined large response bytes |
| `CAPTURE_DOWNLOAD_SECONDS` | 600 | Lifetime of each GET, including preparation and slow transfers |

Keep the byte limit below the disk and memory space available to the worker. The directory can look empty while open files still occupy space. On the host, use `lsof -a -p <worker-pid> +L1` for open unlinked files and `df -h data/capture` for remaining space, substituting the configured path if needed.

## Devices

- PUT /v1/items/{id} with a fixed Content-Length and JSON fields id (lowercase UUID), createdAt (Unix milliseconds), source (android, mac, windows, ride or clip), optionally quote (text marked in another app, kept apart from the person's own), text (UTF-8, subject to runtime string and available memory limits) and audio (empty for text, wav for recordings). For audio, send the original 16-bit PCM WAV as audio/wav, up to 256 MiB, and the metadata as padded base64 UTF-8 JSON in X-Flint-Item (32 KiB decoded). A capture with a picture, JPEG or PNG up to 8 MiB, goes whole in one request of its own type ([WIRE.md](WIRE.md#request-shapes)), so it is never kept without its picture. Keep headers out of proxy logs.
- A 201 or 200 with the matching id confirms storage. Retain the pending item for every other outcome. Conflict returns 409. Busy and unavailable return 503. Uploads, previews, audio and history have separate limits while preparing responses. Preparation slots are released before sending. The download budget stays in use through transfer and cleanup. The listener closes a response after 30 seconds without a Node HTTP `drain` event. A client reading too slowly to drain the buffer can be disconnected even if it reads a few bytes at a time.
- GET /v1/previews returns up to 100 previews, newest first. Each row has a title and a truncated flag. Its text holds at most 280 UTF-16 code units of preview, using the transcript when there is no note text. The flag indicates that text was cut. A preview is for display only.
- GET /v1/captures returns every capture in pages, newest first, and searches them. PUT /v1/items/{id}/marks keeps the moments a person marked while recording. GET /v1/items/{id}/checksum reads a recording back from storage, so that a device can compare it with its own copy before deleting that. [WIRE.md](WIRE.md#routes) has the shapes.
- GET /v1/recent keeps the original five fields and the complete original text for older clients. It never substitutes transcripts. Both lists return 503 if a required object cannot be read. A failed sample cache write still allows a preview from the verified text.
- GET /v1/items/{id} returns the full original fields, the title, any separate transcript with its word times and what was heard, the recording's length and its marks. GET /v1/items/{id}/audio returns the recording and GET /v1/items/{id}/pictures/{sha256} a picture. A missing id returns 404. Clients can fall back to the older list only when the preview path is missing.

## Functions

`capture::put` accepts text or an inline short WAV. It and `capture::transcribe` refuse a call with a field they do not take, by its name. `capture::get` and `capture::recent` read one record and a bounded list of previews respectively. `capture::search` finds captures whose title, text, quote or transcript hold every word of `query`, newest first. Without `query` it lists captures, and `from` and `to`, ISO 8601 times with their zone, keep either to a time span. It reads the notes themselves, eight at a time, stops at `limit`, and looks through up to 400 captures per call. While its `next` isn't null, older ones weren't searched yet: pass it as `before` to go on. `unheard` counts the recordings without a transcript that this call passed and didn’t find, and names the newest 20 by id: nobody searched what was said in them. Two searches run at once, further ones wait. A text over 4 MiB is searched at its beginning and end only. The inline console call reports `too_large` if the combined text and transcript exceed 4 MiB. Open those in a native app. Use `capture::transcribe` with `id` and `action: "queue"` to request work without waiting or `action: "cancel"` to cancel a pending request. Without an action it attempts the recording immediately and returns `text`, empty if no transcript is available yet. A saved transcript is reused. Check `transcription` on `capture::get` for pending or failed work.

`capture::keep` is for iii's `identity` worker alone, which passes on what the person shares from a phone it has signed in. It takes `id` (a lowercase UUID), `createdAt` (whole Unix milliseconds), `text` and optionally `quote` (text marked in another app, left out when there is none), and keeps them with the source `android`. `text` may be empty only beside a `quote`, and both together hold at most 64 KiB of UTF-8. The same `id` with the same three other fields answers `created: false`. With anything else it fails as `conflict`, so a retry has to send the same `createdAt` too. Other reasons are `invalid`, `too_large`, `refused` (somebody else called) and `unavailable` (ask again later with the same capture).

## Events

`capture::on-saved` announces the id after the winning write. `capture::on-transcription` announces the id when the generated title of a saved capture, or the `transcription` or the transcript of a saved recording, changes, clean-up included: read `capture::get` for where it is now. It can also come when nothing changed, after a write whose answer was lost. Delivery is best effort. A consumer needs to reconcile missed events.

## Permissions

The worker’s agent permissions let agents read notes through `capture::recent`, `capture::search` and `capture::get`. A model that reads a note sends it to its provider. Audio, pictures, saving and transcribing stay closed to agents: of a picture they learn only that it is there. To keep notes from agents, deny `capture::*` in the approval gate.

### Who can read captures

- **Devices** can read history, detail, original audio and pictures through the [device listener](#who-can-reach-the-listener). Its login check is separate from engine permissions.
- **Agents and other workers.** `capture::get`, `capture::recent` and `capture::search` use `callers: "any"`. Every engine connection the approval gate allows can read notes and transcripts through them.
- **Console.** `capture::put` and `capture::transcribe` use `callers: "app"`. This admits Capture itself and any engine connection identified as a console browser. Pages in the same tab share that identity. Restrict access to the console and worker port.
- **Phones signed in with `identity`.** `capture::keep` takes what a signed-in phone shares, from iii's `identity` worker alone, and gives it nothing to read. Restrict access to the worker port.
- **Storage.** The private state index holds references to originals, samples, transcripts and titles. The objects in `CAPTURE_BUCKET` contain readable text, pictures and audio. Hashed names and signed transfers do not isolate the bucket from other workers with storage access. Restrict bucket access and protect signed URLs, backups and logs. Keep request payload tracing off.

The first preview of an older large note streams it through a digest check and stores a reusable sample. Device detail and the legacy list verify each referenced object before sending a response. The device needs enough memory for the opened note.

## Rollback

**Run `compose::remove` first** in the running Compose project before reverting to a definition without Capture. Removing an entry from a separate deployment file can leave the old worker running.

```sh
iii call compose::remove worker=capture
iii call compose::status
```

Wait for removal to finish and confirm Capture is no longer running before applying the previous definition. Retire the Serve route before reusing its target. Keep pending items on devices.

An older version still reads captures that have word times, marks, a length or a cleaned transcript. It ignores those fields and can't add a title or a transcript to such a capture. The same goes for captures with marked text or a picture: it shows the rest of them, leaves their records as they are, and refuses new ones, so keep those pending on devices. Go forward again rather than editing records. An older version also lets every key read, and so does a device let in by its codes.

Preserve the state index and storage bucket together. If restoring from backup, restore both from the same point in time. A missing object can make detail or history return 503.
