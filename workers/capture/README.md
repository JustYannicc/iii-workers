# capture

Keep each original thought as an immutable record. A person can read recent text and ask for a voice recording to be transcribed from the Capture page. Client devices can retry a save without creating a second item.

## Install

```sh
iii call compose::add worker=capture
```

Use the stock state worker with private namespaces and durable compare-and-set, and the storage worker with a persistent local bucket and signed PUT and GET enabled. The optional voice worker is needed only for transcription.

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

Set `CAPTURE_ALLOWED_LOGIN` in the environment Compose reads. Leaving it empty keeps the listener off. Point private Tailscale Serve at `127.0.0.1:8765` and follow the proxy and disk requirements under Configuration. Back up state and storage together. The worker’s data directory holds temporary files only.

## Quickstart

```sh
iii call capture::status
```

This reports the protocol version and speech function name. It does not start a model or prove that one is running. Open Capture in the console to see the latest 100 records. A device can submit an original once its private listener is configured.

## Configuration

**Stored originals (MiB)** (`maxStoredMib`) defaults to 65,536 MiB (64 GiB). It counts the UTF-8 text and WAV bytes of every indexed original. Samples, titles, transcripts, temporary files and storage overhead need additional space. Lowering the limit keeps all existing captures. Until the first settings read or when a new capture would exceed the limit, the listener returns 503 and `capture::put` returns `unavailable`. Reads and identical retries still work. Raise the limit in the worker’s settings to admit more captures. Run a single Capture writer per index so device and console saves share the same capacity check.

**Capture title model** (`titleModel`) defaults to off. When enabled, a background job titles notes saved while a model is selected. **Also title older notes** (`titleOlderNotes`) defaults to off. Turn it on to include existing untitled notes and notes saved while generation was off. Device timestamps never grant permission. It sends at most 2,000 UTF-16 code units from the beginning and end of the text and any available transcript to the selected model through iii’s router. It sends no audio or capture id for titling. The model provider receives the excerpt. Router traces can contain both the excerpt and the generated title, even with payload tracing off on this worker. Choose a model only when that is acceptable.

Saving works while the model is unavailable. The first line or a voice label stands in until a title is saved. A new transcript replaces a caption-only title. The job resumes on startup, new saves and setting changes, and retries pending work after 15 idle minutes. The worker stops after two unusable model answers per note, even across restarts. A new transcript gets a fresh budget. Router outages, unavailable accounts, timeouts, adapter errors and failed title writes delay the next attempt by 15 minutes, doubling up to 24 hours on repeated failures. Changing the model or older-note setting can clear the delay once per note in a rolling hour. The two-answer limit still applies. Long titles are shortened locally at grapheme boundaries. Turning the setting off stops new generations and keeps existing titles. Transcription is still an explicit request.

Configure the trusted device boundary at deployment. `CAPTURE_ALLOWED_LOGIN` enables the listener for exactly one Tailscale login. Without a login the listener is off. By default it listens on `127.0.0.1` at `CAPTURE_PORT`. Expose only /v1 over private Tailscale Serve HTTPS. The proxy must remove client-supplied identity headers and authenticate the user. Local processes on the host are trusted. Do not use a public proxy or Funnel. `CAPTURE_BUCKET` selects a persistent storage bucket, default `files`. Keep it stable for the lifetime of the index.

For a Unix socket instead of TCP, set `CAPTURE_SOCKET` to a short absolute path such as `/run/capture/devices.sock`. This takes precedence over `CAPTURE_PORT`. Use a dedicated local directory that supports hard links, owned by the worker and writable only by that user. Create it before startup. Keep the directory path to 80 bytes or fewer for portability. The socket defaults to mode `0600`. Set `CAPTURE_SOCKET_MODE` to three or four octal digits up to `0777` to change it. A failed socket start never falls back to TCP.

The worker replaces a stale socket it owns only after a refused connection. An active listener, an inconclusive probe or a different file at the path stops startup. The worker reserves names starting with `.cap-t` and `.cap-g` for temporary sockets in that directory. It cleans up abandoned temporary sockets on startup and removes its own socket on shutdown.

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

- PUT /v1/items/{id} with a fixed Content-Length and JSON fields id (lowercase UUID), createdAt (Unix milliseconds), source (android, mac, windows, ride or clip), text (UTF-8, subject to runtime string and available memory limits) and audio (empty for text, wav for recordings). For audio, send the original 16-bit PCM WAV as audio/wav, up to 256 MiB, and the metadata as padded base64 UTF-8 JSON in X-Flint-Item (32 KiB decoded). Keep headers out of proxy logs.
- A 201 or 200 with the matching id confirms storage. Retain the pending item for every other outcome. Conflict returns 409. Busy and unavailable return 503. Uploads, previews, audio and history have separate limits while preparing responses. Preparation slots are released before sending. The download budget stays in use through transfer and cleanup. The listener closes a response after 30 seconds without a Node HTTP `drain` event. A client reading too slowly to drain the buffer can be disconnected even if it reads a few bytes at a time.
- GET /v1/previews returns up to 100 previews, newest first. Each row has a title and a truncated flag. Its text holds at most 280 UTF-16 code units of preview, using the transcript when there is no note text. The flag indicates that text was cut. A preview is for display only.
- GET /v1/recent keeps the original five fields and the complete original text for older clients. It never substitutes transcripts. Both lists return 503 if a required object cannot be read. A failed sample cache write still allows a preview from the verified text.
- GET /v1/items/{id} returns the full original fields, the title and any separate transcript. GET /v1/items/{id}/audio returns the recording. A missing id returns 404. Clients can fall back to the older list only when the preview path is missing.

## Functions

`capture::put` accepts text or an inline short WAV. `capture::get` and `capture::recent` read one record and a bounded list of previews respectively. The inline console call reports `too_large` if the combined text and transcript exceed 4 MiB. Open those in a native app. `capture::transcribe` sends a saved WAV up to 10 MiB to the configured voice worker only on request. Its backend may send the audio to a remote provider. Its first nonblank transcript is saved separately and reused. Silence returns an empty result that can be retried. The original remains unchanged.

## Events

`capture::on-saved` announces the id after the winning write. Delivery is best effort. A consumer needs to reconcile missed events.

## Permissions

Only the worker and its console page call the content functions. The device listener checks the login separately. Original bytes travel over signed storage URLs. Keep request payload tracing off. The private state index holds references to originals, samples, transcripts and titles. Back up the state and storage data together. The first preview of an older large note streams it through a digest check and stores a reusable sample. Device detail and the legacy list verify each referenced object before sending a response. The device needs enough memory for the opened note.
