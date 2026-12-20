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

No settings. Configure the trusted device boundary at deployment. `CAPTURE_ALLOWED_LOGIN` enables a loopback listener on `CAPTURE_PORT` for exactly one Tailscale login. Without a login the listener is off. Expose only /v1 over private Tailscale Serve HTTPS. The proxy must remove client-supplied identity headers and authenticate the user. Local processes on the host are trusted. Do not use a public proxy or Funnel. `CAPTURE_BUCKET` selects a persistent storage bucket, default `files`. Keep it stable for the lifetime of the index.

## Devices

- PUT /v1/items/{id} with a fixed Content-Length and JSON fields id (lowercase UUID), createdAt (Unix milliseconds), source (android, mac, windows, ride or clip), text (UTF-8, subject to runtime string and available memory limits) and audio (empty for text, wav for recordings). For audio, send the original 16-bit PCM WAV as audio/wav, up to 256 MiB, and the metadata as padded base64 UTF-8 JSON in X-Flint-Item (32 KiB decoded). Keep headers out of proxy logs.
- A 201 or 200 with the matching id confirms storage. Retain the pending item for every other outcome. Conflict returns 409. Busy and unavailable return 503.
- GET /v1/recent returns an array, newest first. GET /v1/items/{id}/audio returns a recording on demand.

## Functions

`capture::put` accepts text or an inline short WAV. `capture::get` and `capture::recent` read the stored record and recent list. `capture::transcribe` sends a saved WAV up to 10 MiB to the configured voice worker only on request. Its backend may send the audio to a remote provider. Its result never replaces the original.

## Events

`capture::on-saved` announces the id after the winning write. Delivery is best effort. A consumer needs to reconcile missed events.

## Permissions

Only the worker and its console page call the content functions. The device listener checks the login separately. Original bytes travel over signed storage URLs. Keep request payload tracing off. Back up the state and storage data together.
