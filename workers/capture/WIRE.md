# Capture device protocol and storage

The listener accepts one original per id. A retry reads the stored text and recording back, and puts them there again if they are missing or damaged. Keep the pending capture until a PUT returns 201 or 200 with the matching id. Retry the same capture after a lost response. A 409 means a different original already has the id.

The tests use a loopback listener with in-memory state and storage. `tests/wire-client.ts` reads raw HTTP/1.1 responses. The fixtures compare status lines, header order and bodies byte for byte, replacing only the Date value.

## The listener

- Off unless `CAPTURE_ALLOWED_LOGIN` is set to something other than blanks. With a login set, a nonblank `CAPTURE_SOCKET` selects a Unix socket. Otherwise `CAPTURE_PORT` must be a TCP port from 1 to 65535 on `127.0.0.1`. Both transports use the same HTTP handler and identity check. See `socket-start.test.ts` and `socket.test.ts`.
- Node’s HTTP/1.1 server allows up to 64 KiB of request headers and ten minutes to receive the request. See the server limits test in `wire.test.ts`.
- The listener checks identity (`403`), then the [key](#keys) (`401`), then preparation capacity (`503`), then the route.

## Identity

- The request must carry exactly one `Tailscale-User-Login` header whose value, trimmed and in any case, equals `CAPTURE_ALLOWED_LOGIN`. A missing, duplicate or mismatched header returns `403` on every path. See the identity test in `wire.test.ts`.

## Keys

Off unless `CAPTURE_KEY_ADDRESS` and `CAPTURE_KEY_FILE` are set. Without them the three requests below answer `404` and an `Authorization` header says nothing. A key comes on top of the login above and never stands in for it. See `keys.test.ts`.

A device keeps a P-256 key that never leaves it, and signs in with it for a bearer:

| Request | Body | Answers `200` with |
| --- | --- | --- |
| `POST /v1/key/value` | `{}` | `{"random","ends_at"}`: a value to sign, good once and for 30 seconds |
| `POST /v1/key/code` | `{"code","says","proof"}`, purpose `capture-pair` | `{"nr"}`: the key is on the list now. `code` is what `keys new` printed, `says` the device's name, 1 to 60 characters without control characters or a web address |
| `POST /v1/key/session` | `{"proof"}`, purpose `capture-connect` | `{"bearer","ends_at"}`: good for 15 minutes |

Times are Unix milliseconds. A body has a `Content-Length` of at most 8 KiB. A request with an `Origin` header is `403`: no page signs in here.

`proof` is `{"key","random","time_ms","signature"}`. `key` is the public key as 65 bytes, uncompressed, beginning with 4. `signature` is ECDSA with SHA-256 as 64 bytes, r and s. Both are base64url without padding, in exactly the form encoding gives. What is signed are seven lines in UTF-8 with a line feed between them and none at the end:

```
iii device sign-in 1
<purpose>
<CAPTURE_KEY_ADDRESS>
none
<key>
<random>
<time_ms>
```

The listener writes these lines itself, from what it expects. The device's clock may be 5 minutes off.

Every other request then carries `Authorization: Bearer <bearer>`. A transfer that began in time may finish after the bearer ran out. After a restart of the worker every device signs in again. A device has at most 8 bearers: a further one ends its oldest.

A refusal is `401` with `{"code"}`:

| `code` | What it means |
| --- | --- |
| `TAKEN_BACK` | the key was on the list and was taken off, for good |
| `NOT_LET_IN` | the key isn't on the list |
| `BAD_PROOF` | the signature, the clock or the value isn't good: get a new value and sign again |
| `UNKNOWN_CODE` | the code is wrong, used, too old or for another device, or five wrong ones came before it |
| `SESSION_OVER` | the bearer ran out, or never was one: sign in again |
| `KEY_NEEDED` | the listener wants a key from this device |

A key is let in to read captures and put them in, or only to put them in. One of the second kind may send `PUT /v1/items/{id}` and `GET /v1/items/{id}/same/{digest}`. Everything else answers `403` with `{"code":"ONLY_PUTS_IN"}`, its own captures included: signing in again changes nothing. While no key is required, the login alone still reads.

None of them says anything about a capture: a device keeps what it has and sends it later. When the answer to `/v1/key/code` got lost, sign in: the code may have been used up for this key.

A bearer that isn't good is refused even where none is needed. An `Authorization` header that doesn't begin with `Bearer cap_` counts as none.

With `CAPTURE_KEY_REQUIRED=yes` a request without a bearer is `KEY_NEEDED`, unless exactly one `X-Forwarded-For` header holds exactly one of the addresses in `CAPTURE_KEY_EXEMPT`.

Taking a device off counts from its next request on, and ends its running transfers within about a second. An upload whose last byte had arrived by then is still kept, and its answer is lost. If the list can't be read, or its file was moved or replaced while the worker runs, a request with a bearer and signing in are `503` until the worker starts again.

## Routes

The request target must match exactly, including any query string. Only `/v1/captures` takes one. Other paths and methods return `404`. The `{id}` segment must match the lowercase UUID pattern `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`. See the route tests in `wire.test.ts`.

| Method | Path | Answers |
| --- | --- | --- |
| `GET` | `/v1/recent` | `200`, a JSON array of up to 100 items, newest `createdAt` first, the same `createdAt` by `id` ascending |
| `GET` | `/v1/items/{id}/same/{digest}` | `200`, whether the server has exactly this capture |
| `GET` | `/v1/previews` | `200`, up to 100 previews in the same order as recent |
| `GET` | `/v1/captures` | `200`, one page of all captures, below |
| `GET` | `/v1/items/{id}` | `200`, the full original item with its title and what was made from it, below |
| `PUT` | `/v1/items/{id}` | `201` when kept now, `200` for an identical retry, once its contents are read back from storage or put there again. The body is `{"id":"<id>"}` |
| `GET` | `/v1/items/{id}/audio` | `200`, the recording exactly as it was sent, `audio/wav` |
| `GET` | `/v1/items/{id}/pictures/{sha256}` | `200`, the picture exactly as it was sent, `image/jpeg` or `image/png` |
| `GET` | `/v1/items/{id}/checksum` | `200` with `{"id","bytes","sha256"}` of the recording, read back from storage for this answer |
| `PUT` | `/v1/items/{id}/marks` | `200` with `{"id":"<id>"}`, the marked moments kept instead of any before |

**`/v1/captures`** takes `limit` (1 to 100, 50 without it), `before` (the `next` of the page before) and `q` (words to find in title, text and transcript, up to 200 characters, percent-encoded). Any other parameter or value is `400`. It answers `{"items":[…],"next":"…"}`, where `next` is `null` on the last page. A page of a search looks through up to 400 captures, so it can hold fewer items than `limit`, or none, while `next` is set. A capture whose stored text is missing or damaged is listed as "Unreadable capture", also in a search, so that it never hides the older ones. An item has the fields of a preview and, for recordings, `seconds`, `marks` (how many) and `transcription` (the state of a transcript that isn't there yet), each left out when unknown or empty.

**`/v1/items/{id}`** adds, when they exist: `quote`, `pictures` (as they were described), `transcript` (cleaned up when clean-up is on), `heard` (what the recognizer heard, only when `transcript` was cleaned), `words` (`{"text","start","end"}` in seconds, one per whitespace-separated word of `transcript`, in order), `marks` (seconds from the start, ascending), `seconds`, `transcription`, and `cleanupLimitedUntil` (milliseconds: `transcript` is still as heard, because the clean-up model's usage limit is reached, and Capture asks again then). Recordings kept before these were added have no `seconds`.

**`/v1/items/{id}/checksum`** lets a device delete its own copy safely: only when the length and SHA-256 equal those of the WAV it sent. `404` for an unknown capture or one without a recording, `503` when the stored recording is missing or damaged, or its record can't be saved to disk.

**`/v1/items/{id}/same/{digest}`** says whether the server has exactly what a device sent, for any capture: `{"same":true}` or `{"same":false}`. It reads the contents back from storage for each answer. An unknown id is `false` too. `503` when something can't be read: ask again later, and if that stays so, send the capture again. The digest is the SHA-256, in lowercase hex, of these seven lines in UTF-8 with a line feed between them and none at the end:

```
iii capture 1
<id>
<createdAt>
<source>
<SHA-256 of the text, also of an empty one>
<SHA-256 of the quote, or ->
<SHA-256 of the WAV, or ->
```

The inner digests are lowercase hex too, over the UTF-8 of the strings and the bytes of the file. For the item of `quote.test.ts`, `digestOf` computes it. A capture with a picture has an eighth line, `picture <SHA-256 of the picture>`. Without one there is no such line.

**`/v1/items/{id}/marks`** takes `{"marks":[12,95]}` with a `Content-Length` of at most 64 KiB: 1 to 1000 distinct whole seconds, ascending. `404` for an unknown capture, `400` for one without a recording. Marks aren't part of the original, so they never make a repeated `PUT` of it a conflict. See `captures.test.ts`.

## Request headers read

- `Tailscale-User-Login`: who is asking (above).
- `Authorization`, and with a key required `X-Forwarded-For`: see [Keys](#keys). `Origin` on the requests of a key.
- `Content-Type`: its media type, before any `;`, trimmed and in any case: `application/json` for a text capture, `audio/wav` for a recording, `application/vnd.iii.capture` for a whole capture.
- `X-Capture-Item-Bytes`: how many bytes of a whole capture are its item.
- `Content-Length`: required for a `PUT`, a whole number above 0. A body sent chunked, without it, is `400`.
- `X-Flint-Item`: a recording's metadata. A text capture must not carry it.

These are the only headers the worker reads directly. Node handles HTTP framing and connection headers.

## Request shapes

An item is a JSON object with exactly these five fields, `quote` when there is one and `pictures` when there is one: `id` (the lowercase UUID of the path), `createdAt` (whole Unix milliseconds, 1 to 8640000000000000), `source` (`android`, `ride`, `mac`, `windows` or `clip`), `text` (a string with no application length limit) and `audio` (`""` for text, `"wav"` for a recording). The text must not be blank unless `audio` is `"wav"` or there is a `quote` or a picture.

`quote` is text the person marked in another app: 1 to 100,000 UTF-16 code units, not blank, left out when there is none. It belongs to the original like the text does, and is kept and shown apart from it, since it is somebody else's. The sending app fills it in, so it proves nothing. An item without it may still hold words of others.

`pictures` is `[{"type","bytes","sha256"}]`, left out when there is none: `type` is `image/jpeg` or `image/png`, `bytes` the length, `sha256` the digest in lowercase hex. It holds exactly one picture for now. The picture belongs to the original like the text does. It is kept byte for byte, with whatever its file holds besides the picture, and a phone's photo can say where it was taken. Draw a picture anew before sending it, or take such details out.

- **A text capture**: `Content-Type: application/json`, no metadata header, and the item as the body in strict UTF-8, with `audio: ""`. Test: `wire.test.ts`, "text: …".
- **A recording**: `Content-Type: audio/wav`, the item with `audio: "wav"` as padded standard base64 of its UTF-8 JSON in `X-Flint-Item` (the value must be exactly what re-encoding the decoded bytes gives; two copies of the header arrive joined by `, ` and fail that), and the WAV as the body. The WAV is 16-bit PCM: `RIFF`/`WAVE` whose RIFF size is the body's length less 8, at least 46 bytes, at most 1024 chunks, each padded to an even length and ending exactly at the end; one `fmt ` chunk (format 1, one or two channels, 8000 to 192000 Hz, 16 bits, block align of two bytes per channel, byte rate of rate times block align) before one `data` chunk that is not empty and holds whole frames. Other chunks are allowed and kept. See the recording cases in `wire-audio.test.ts`.
- **A whole capture**: `Content-Type: application/vnd.iii.capture`, and as the body the item in strict UTF-8, then the bytes of its picture, then its WAV when `audio` is `"wav"`, directly after each other. `X-Capture-Item-Bytes` is the length of the item, and the three lengths must add up to `Content-Length`. This is the only way to send a picture, and a capture without one may come this way too. Nothing is kept until all of it is here and matches: the picture's length, digest and first bytes, and the WAV's shape. See `pictures.test.ts`.
- Invalid metadata, a mismatched item id or kind, and unsupported media types return `400`. Node uses `Content-Length` to delimit the request body.

## Status codes

| Code | When |
| --- | --- |
| `200` | any successful `GET`, or a `PUT` whose item, text, picture and recording equal what is kept under its id |
| `201` | a `PUT` that kept a new capture |
| `400` | a request that breaks the shapes above |
| `401` | the [key](#keys), with a `code` |
| `403` | identity, a page asking for a key's sign-in, or a [key](#keys) that only puts captures in, with a `code` |
| `404` | no such route; no capture with that id; `…/audio` of a capture without a recording; `…/pictures/…` with a digest that none of its pictures has |
| `409` | a `PUT` of an id already kept with any other field, text, picture or recording, including losing a race for it |
| `413` | a `Content-Length`, an item or a picture above the limit for its kind |
| `503` | no preparation slot or download capacity, the stored limit is unknown or would be exceeded for a new original, a recording cannot be spooled, a required state or storage operation failed, a digest or length differed, response preparation failed, or an unexpected error occurred before headers were sent |

A refusal can come before the whole body was read, and closes the connection. A client that is still writing may see a broken connection instead of the code, so check sizes and kinds before sending.

If the client ends an upload early, Node can answer directly with `HTTP/1.1 400 Bad Request`, `Connection: close` and no body. See the cut-short upload in `wire-audio.test.ts` and the busy and unavailable cases in `wire.test.ts`.

## Response headers and bodies

For HTTP/1.1 requests with default connection handling, the listener sends the following headers in order, followed by Node’s `Date` header.

```
cache-control: no-store
content-length: <bytes>
content-type: application/json | audio/wav | image/jpeg | image/png
x-content-type-options: nosniff
```

- A success (`200`, `201`) is followed by Node's `Connection: keep-alive` and `Keep-Alive: timeout=5`, and the connection serves the next request.
- When the worker refuses a request, it sends `connection: close` first, writes `{}` (or the `code` of a key that was refused) and closes the connection. Node’s own HTTP errors, including an early end of the body (`400`), a request timeout (`408`) and oversized headers (`431`), have no body.
- The legacy list returns only `audio`, `createdAt`, `id`, `source`, `text`, in that order, without any `quote` or picture. Text is always the original.
- Detail adds `transcript` when present, then `title`. A transcript never replaces the original.
- Previews use the same five fields with shortened text, followed by `title` and `truncated`, and `quote` with its first 280 code units when there is one. `pictureCount` says how many pictures belong to it, and is left out when there are none. Marked text never makes a title and is never mixed into `text`. In a search it is the stretch around the first hit. The text comes from the note or, when absent, the transcript. It holds up to 280 UTF-16 code units cut at a grapheme boundary. The title falls back to the first line or a label until a generated title is available.

See the exact responses in `wire-fixtures.ts` and the keep-alive test in `wire.test.ts`.

## Limits

| What | Limit | Over it |
| --- | --- | --- |
| a text capture's JSON body | Node’s `buffer.constants.MAX_STRING_LENGTH` in bytes, subject to available memory | `413` for a larger declared length |
| all indexed originals | `maxStoredMib` MiB, 65,536 by default, including UTF-8 text, picture and WAV bytes | `503` for a new capture |
| a recording's body | 256 MiB (268435456 bytes) | `413` |
| a picture | 8 MiB (8388608 bytes) | `413` |
| the item of a whole capture | 4 MiB (4194304 bytes) | `413` |
| a recording's metadata | 32 KiB (32768 bytes) decoded | `400` |
| request headers | 64 KiB | Node's `431` |
| one request | 10 minutes | Node's `408` |
| concurrent preparations | one upload, one preview list, one audio read, two pictures, one checksum, two marks, four requests to sign in, four pages of `/v1/captures`, and two slots shared by history and detail | `503` |
| `GET /v1/recent` and `GET /v1/previews` | 100 items | the oldest are left out |

For a new recording the listener checks the declared WAV length and caption bytes before reading the body. It then hashes the WAV into a private file and sends it to storage as a stream. The worker checks the total again when saving, with console and device saves serialized in one process. It checks existing ids for a retry or conflict before applying the limit. Reads proceed even before the first settings load. See `capacity.test.ts` and `spool-wire.test.ts`.

Preparation slots are released before sending. WAV and encoded history or detail downloads over 256 KiB also reserve their full length until transfer and cleanup finish. Defaults allow six such downloads and 512 MiB combined. Exceeding either returns 503. History and detail over 2 MiB need temporary disk space for the entire response. Each GET has a ten-minute lifetime by default. Responses close after 30 seconds without draining. A failure after headers closes the connection.

See [Configuration](README.md#configuration) for the settings. `wire.test.ts` covers large text and simultaneous requests. `wire-audio.test.ts` checks an oversized recording. `wire-large.test.ts` checks the exact 256 MiB recording limit and both sides of the metadata boundary. `downloads.test.ts`, `stalled-reader.test.ts` and `stream-response.test.ts` cover download limits and cleanup.

## How captures are kept

- **The index** is in iii's state worker, in a private namespace the worker claims with `state::claim-namespace` (`functions_prefix: "capture"`, `scopes: ["capture.items"]`) and reaches through `capture::state::get`, `capture::state::list` and `capture::state::compare-and-set`. Each capture is one record under its id in the scope `capture.items`. The first compare-and-set uses `durable: true` without `expected`. Here is a short capture with automatic titles off.

  ```json
  {
    "audio": "wav",
    "createdAt": 1700000000000,
    "id": "<id>",
    "source": "mac",
    "text": {
      "bytes": 9,
      "key": "captures/<sha256(id)>/text-<sha256(text)>",
      "sha256": "<sha256(text)>"
    },
    "titleEnabledAtSave": false,
    "version": 1,
    "wav": {
      "bytes": 1644,
      "key": "captures/<sha256(id)>/wav-<sha256(wav)>",
      "sha256": "<sha256(wav)>"
    }
  }
  ```

  `text` is `null` when the text is empty and `wav` is `null` for a text capture. Hashes are SHA-256 in lowercase hex, of the id's UTF-8, the text's UTF-8 and the WAV's bytes.

- Older records can omit `titleEnabledAtSave`. A recording can have a separate `transcription` request with status, failure count, next attempt time and an optional lease identifier. Older records without a request stay unqueued. Subsequent compare-and-set writes can add a sample, title, transcript and retry or lease metadata. These fields do not change the original or affect retry equality. Derived objects use the same text key format with the hash of `<id>/sample`, `<id>/title` or `<id>/<lease>/transcript` (previously `<id>/transcript`) in place of the hash of the id.
- **The contents** are objects in iii's storage worker, in the bucket `CAPTURE_BUCKET` names (`files` when unset), at the keys the record names: the text as `text/plain; charset=utf-8`, the WAV as `audio/wav`, a picture under `picture-<sha256(picture)>` as its own type, with text encoded from the decoded JSON string and WAV bytes unchanged. The worker transfers them through addresses signed by `storage::presignUrl`. A read checks the length and SHA-256 against the record.
- The worker writes the contents before creating the record. A writer that loses the race for an id tries to remove only its own objects the winner does not use.

`layout.test.ts` builds this layout from the description above, reads it back through the listener (recent, audio, identical retries answer `200`, changed ones `409`), and checks the full records and objects for new short captures. `store.test.ts` covers the durable write and hash checks.
