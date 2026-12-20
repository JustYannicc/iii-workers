# Dictation through the gateway

Status: **proposed, not built.** Nothing in this document works today. It proposes how a dictation app would ask the front door to clean up text it already has, and how a later door would take live audio.

- **What exists today**, and is referred to below by name: the front door, its [per-key caps](../workers/gateway/README.md#daily-client-key-caps) with their `models` and `endpoints` lists and the refusals `403 cap_not_allowed`, `429 cap_reached` and `403 cap_websocket_unsupported`, the door's reserved `/v1/iii` namespace, and `gateway::turn`.
- **What does not exist** and is proposed here: the `cleanup/` model prefix, the `iii_cleanup` request field, the `cleanup_*` error codes, the Voice functions `voice::cleanup` and `voice::dictation::stream`, and live dictation on the realtime door.
- **Today a `chat/completions` request naming a `cleanup/…` model is relayed to the proxy like any other model request**; the door does not reserve that prefix yet.

## Text clean-up through `POST /v1/chat/completions` (proposed)

The front door would reserve model names starting with `cleanup/`. It would answer these requests itself and never relay them to the proxy, even on failure. It would check the client key as [the limits read](../workers/gateway/README.md#the-pools-limits-for-a-client-get-v1iiilimits) does, with a separate `GET /v1/models` carrying no dictation data.

- **Profile.** From `model: "cleanup/<profile>"` strip only `cleanup/`. The rest must match `/^[A-Za-z0-9_.-]{1,64}$/` and name an exact, case-sensitive key in Voice's proposed `speech.cleanup` settings. There is no default profile.
- **Text.** Each entry in `messages` must have role `user` or `assistant` and a string `content`. Take the last user message's content verbatim. No earlier text goes to Voice. Refuse a missing user message, non-text content, system or developer messages and any client override of the prompt or underlying model.
- **Optional fields.** Besides `model` and `messages`, accept only `stream` (boolean, default false) and a top-level `iii_cleanup` object with optional `language` (`"en"` or `"de"`) and `context`. The only context fields are `selection`, `clipboard` and `screen`, each a string. The door passes only fields the profile permits, and Voice enforces the profile's list again on its side. The door never infers context from other messages or reads it from the device.
- **Bounds.** The text is at most 100,000 UTF-16 code units and each context field at most 16,384. Anything longer is refused with `cleanup_invalid_request`.

The gateway would call the proposed `voice::cleanup {text, profile, language?, context?: {selection?, clipboard?, screen?}} → {text, source: "model" | "dictionary"}`. Voice applies `dictionary::lookup` to the whole text first. If the profile's model is unavailable, Voice returns the dictionary result with `source: "dictionary"`. Both sources are successes.

**Answer.** Return the requested model name and one assistant choice in a Chat Completions response. Its `message.content` is the returned text. With `stream: true`, wait for the result before sending headers, then send one `chat.completion.chunk` with the whole text in `choices[0].delta.content`, followed by `data: [DONE]` over server-sent events.

**Failures.** Both modes use the same HTTP status and fixed `error.code` before any stream starts.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `cleanup_invalid_profile` | Empty or malformed suffix |
| 404 | `cleanup_unknown_profile` | No such profile in Voice |
| 400 | `cleanup_invalid_request` | Invalid messages, fields or overrides |
| 503 | `cleanup_unavailable` | Voice or the dictionary is unavailable. Send `Retry-After` in seconds. The app can paste its own dictionary-corrected transcript immediately. |

## Daily client key caps

The existing caps would apply before calling Voice. A capped key would need the full `cleanup/<profile>` in `models` and `/v1/chat/completions` in `endpoints`. An unlisted pair gets `403 cap_not_allowed`, and an exhausted cap gets `429 cap_reached` with `Retry-After`, as for any capped model today. Neither spends a slot.

One dispatched clean-up would count as one request. Counting tokens and cost needs Voice to report what it spent, and `source: "dictionary"` alone does not prove nothing was spent: Voice can fall back to the dictionary after a timeout, an invalid model answer, or a failed attempt that was still billed. So a future `voice::cleanup` answer must say which of three cases happened:

- **No model dispatched.** The dictionary answered without any model call; this costs nothing.
- **Measured.** Every model attempt, retries included, with its model, input and output tokens and the price basis.
- **Unknown.** An attempt was made but what it spent is not known.

Until Voice reports all three, a clean-up model may only be capped by requests. The proposed change to the cap settings would refuse an entry that lists a `cleanup/` model and sets `tokens` or `costUsd` when the setting is written, so a dictation key could never be closed for the day by counts nobody measured. (Today's cap settings do not look at the model prefix.) The proposed `voice::cleanup` above returns only `text` and `source`, so it reports no usage yet.

## Live dictation over the realtime door (proposed, later)

Today the front door refuses `/v1/realtime` with 404 for every key, before any cap check. The proposal is to serve live transcription there, through the realtime interface's transcription mode (`/v1/realtime?intent=transcription`), with the client committing each utterance and audio at 16 or 24 kHz, rather than adding a new route. A capped key would get `403 cap_websocket_unsupported` before the upgrade and spend no allowance.

For each utterance the gateway would open one call, with an id local to the connection and no resume, and translate between the realtime messages and the proposed Voice engine messages:

`voice::dictation::stream {audio: InputStream, writer_ref: OutputStream, language: "en" | "de", cleanup?: profile, format: "pcm16" | "opus", sample_rate: 16000 | 24000} → {samples, segments}`

- **Into Voice.** `{kind: "audio", seq, audio_base64}` messages, `seq` starting at 0 and increasing by one, each holding at most 200 ms of mono little-endian PCM16 or one raw Opus packet. On the client's commit, `{kind: "stop", seq}` with the next number, after which the input is closed. A disconnect cancels the call. EOF alone never commits. No context is passed on the live stream.
- **Out of Voice.** `{kind: "partial" | "final" | "closed", segment, text}`, `segment` starting at 0. A partial replaces the previous partial for its segment. A final may arrive more than once, so the gateway keeps the last final per segment and forwards a segment's final only when it differs from the one it already sent; delivery itself is not promised to be exactly once. `closed` carries the whole corrected text, which replaces the utterance rather than being appended. The gateway maps these onto the realtime door's transcription events.
- **Bounds.** At most 15,000 packets per utterance. At most 30 seconds of uncommitted PCM: a packet that would go past it fails the call. The call is also cancelled after 15 seconds idle, 300 seconds of audio in all, or 6 minutes of wall time.

## What is missing

- **The two Voice functions**, the profile settings, and a way for the gateway to read which context fields a profile permits.
- **A private bidirectional transcription stream in the router.** Today `router::transcribe` takes a whole `audio_base64` recording and returns one whole result. Live dictation needs an audio stream, a writer, language, sample rate, format, the selected live and final model ids and bounded language hints. Each committed segment needs an exclusive end offset in samples so the final pass starts at the first uncommitted sample. The speech provider gets no clean-up prompt, profile or context.
- **Request payloads kept out of the router's traces.** The stock router keeps request payloads in traces even when the calling worker disables its own payloads. Until that changes, neither door may send a person's data through it.

## What is recorded, and what never is

Record one `gateway::turn` per clean-up or live utterance, with the kind of turn, masked caller, path, validated model name when present, outcome, timings and available usage. Keep estimates separate from reported counts. Never put audio, transcripts, corrected text, prompts or context in logs, traces or events, including on failure.

## What only the person decides

Only the person can allow the app to send selected text, clipboard contents or screen text for a profile. Each is off by default. The app leaves out anything the person has not allowed, and a request cannot widen the profile's permissions.
