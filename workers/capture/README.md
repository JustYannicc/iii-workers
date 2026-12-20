# capture

Keep each original thought as an immutable record. A person can read recent text and ask for a voice recording to be transcribed from the Capture page. Client devices can retry a save without creating a second item.

## Install

```sh
iii call compose::add worker=capture
```

Use the stock state worker with private namespaces and durable compare-and-set, and the storage worker with a persistent local bucket and signed PUT and GET enabled. The optional voice worker is needed only for transcription.

## Quickstart

```sh
iii call capture::status
```

This reports the protocol version and speech function name. It does not start a model or prove that one is running. Open Capture in the console to see the latest 100 records. A device can submit an original once its private listener is configured.

## Configuration

**Capture title model** (`titleModel`) defaults to off. When enabled, a background job titles notes saved while a model is selected. **Also title older notes** (`titleOlderNotes`) defaults to off. Turn it on to include existing untitled notes and notes saved while generation was off. Device timestamps never grant permission. It sends at most 2,000 UTF-16 code units from the beginning and end of the text and any available transcript to the selected model through iii’s router. It sends no audio or capture id for titling. The model provider receives the excerpt. Router traces can contain both the excerpt and the generated title, even with payload tracing off on this worker. Choose a model only when that is acceptable.

Saving works while the model is unavailable. The first line or a voice label stands in until a title is saved. A new transcript replaces a caption-only title. The job resumes on startup, new saves and setting changes, and retries pending work after 15 idle minutes. The worker reserves each attempt durably before calling the model. It stops after two attempts per note, including after a restart. A new transcript gets a new budget. Long titles are clipped locally. Turning the setting off stops new generations and keeps existing titles. Transcription is still an explicit request.

Configure the trusted device boundary at deployment. `CAPTURE_ALLOWED_LOGIN` enables a loopback listener on `CAPTURE_PORT` for exactly one Tailscale login. Without a login the listener is off. Expose only /v1 over private Tailscale Serve HTTPS. The proxy must remove client-supplied identity headers and authenticate the user. Local processes on the host are trusted. Do not use a public proxy or Funnel. `CAPTURE_BUCKET` selects a persistent storage bucket, default `files`. Keep it stable for the lifetime of the index.

## Devices

- PUT /v1/items/{id} with a fixed Content-Length and JSON fields id (lowercase UUID), createdAt (Unix milliseconds), source (android, mac, windows, ride or clip), text (UTF-8, subject to runtime string and available memory limits) and audio (empty for text, wav for recordings). For audio, send the original 16-bit PCM WAV as audio/wav, up to 256 MiB, and the metadata as padded base64 UTF-8 JSON in X-Flint-Item (32 KiB decoded). Keep headers out of proxy logs.
- A 201 or 200 with the matching id confirms storage. Retain the pending item for every other outcome. Conflict returns 409. Busy and unavailable return 503.
- GET /v1/previews returns up to 100 previews, newest first. Each row has a title and a truncated flag. Its text holds at most 280 UTF-16 code units of preview, using the transcript when there is no note text. The flag indicates that text was cut. A preview is for display only.
- GET /v1/recent keeps the original five fields and the complete original text for older clients. It never substitutes transcripts. A storage failure returns 503 on either list route.
- GET /v1/items/{id} returns the full original fields, the title and any separate transcript. GET /v1/items/{id}/audio returns the recording. A missing id returns 404. Clients can fall back to the older list only when the preview path is missing.

## Functions

`capture::put` accepts text or an inline short WAV. `capture::get` and `capture::recent` read one record and a bounded list of previews respectively. The inline console call reports `too_large` if the combined text and transcript exceed 4 MiB. Open those in a native app. `capture::transcribe` sends a saved WAV up to 10 MiB to the configured voice worker only on request. Its backend may send the audio to a remote provider. Its first successful transcript is saved separately and reused. The original remains unchanged.

## Events

`capture::on-saved` announces the id after the winning write. Delivery is best effort. A consumer needs to reconcile missed events.

## Permissions

Only the worker and its console page call the content functions. The device listener checks the login separately. Original bytes travel over signed storage URLs. Keep request payload tracing off. The private state index holds references to originals, samples, transcripts and titles. Back up the state and storage data together. The first preview of an older large note streams it through a digest check and stores a reusable sample. Device detail and the legacy list use temporary disk space for the encoded JSON so every object is verified before sending a response. The device needs enough memory for the opened note.
