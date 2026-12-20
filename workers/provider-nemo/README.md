# provider-nemo

Local speech recognition behind `router::transcribe`. The worker registers one speech-to-text model served on loopback by [NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp/blob/v0.3.1/docs/api.md). It accepts mono PCM16 WAV at 16 or 24 kHz, up to 30 seconds per file.

## Install

Start a local CPU recognizer with a model that supports English and German, such as Parakeet TDT v3. Keep its listener on loopback. The worker does not install the runtime or download weights. Install iii's `state` and `llm-router` workers and set the two environment variables below before starting this worker.

With both variables exported, start a new scratch engine from this repository.

```sh
bundle="$(pnpm pack-worker provider-nemo)"
dir="$(mktemp -d)"
mkdir "$dir/provider-nemo"
tar -xzf "$bundle" -C "$dir/provider-nemo"
pnpm engine --with llm-router --with "$dir/provider-nemo"
```

## Quickstart

Call `router::transcribe` with `provider: "nemo"`, `audio_base64` containing the recording, `mime: "audio/wav"` and optionally `language` (`en` or `de`, including regional variants) and `prompt` (one phrase, up to 600 UTF-16 code units). Omitting the language leaves the choice to the recognizer.

## Configuration

| Host variable | Meaning |
| --- | --- |
| `NEMO_ASR_PORT` | Local HTTP port serving `POST /v1/audio/transcriptions`. Redirects fail. |
| `NEMO_ASR_MODEL` | Exact model id advertised by the recognizer. The router lists it under `nemo`. |

Both are required for recognition. If either is missing or invalid, the worker still serves its functions but advertises no model, answers router readiness with `ok: false` and refuses transcription as `unavailable` without sending audio. The host controls the audio destination. Restart the worker when that binding changes.

## Functions

| Function | Purpose |
| --- | --- |
| `provider::nemo::transcribe` | Called by the router. Returns the model, text and recording length in seconds. |
| `provider::nemo::on_router_ready` | Repeats registration when the router starts. |

`RecognitionFailed.reason` reports `invalid_audio` for an unsupported recording or oversized prompt, `unsupported_language`, `unknown_model`, `busy` while one recording is running, `timeout` after 90 seconds, `unavailable` for transport or HTTP failure, or `invalid_response` for an unusable transcript. Recording duration comes from sample count and does not measure billed time.

## Streaming sessions

Stock `router::transcribe` accepts complete files. The worker advertises `streaming: false`. The TypeScript export `provider-nemo/session` supplies `openRecognizer(final, live, hints)` for hosts of [bounded transcription sessions](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect-adapters/README.md#streaming-transcription-sessions). It registers no additional route.

Pass a final endpoint, an optional live endpoint and active dictionary phrases for the session language. Construct endpoints with `endpoint(port, model)` from trusted host configuration. The session decodes raw mono Opus packets with libopus in WebAssembly or accepts PCM16. It checks the live model before sending hints or audio to `/v1/audio/transcriptions/realtime`. It explicitly commits a window after 25 seconds at a packet boundary, which can cut a word. Interim text can change because the protocol sends both suffixes and revisions in the same field. Only completed text survives a commit acknowledgement. The final pass gets only the uncommitted samples. Without a live endpoint the recording must fit the 30-second tail.

## Permissions and privacy

Call the router. The two provider functions are internal. The worker keeps only its router registration token in iii's state. It sends audio and supplied hints to the local process, disables SDK payload tracing and logs sample counts and rates. The router, client and recognizer have their own tracing and logging. Stock router traces can contain the full recording and transcript. Use synthetic speech until payload suppression and retention are verified at every hop.

## Tests

`pnpm --filter provider-nemo test` exercises loopback HTTP and WebSocket stand-ins, real mono Opus decoding and registration. The decoder can write a generic diagnostic to stderr for corrupt packets.

Start `pnpm engine --with llm-router`, run the worker against that scratch engine and run `pnpm --filter provider-nemo live <folder> <model>`. Supply `en.json` and `de.json` in that folder, each an array of base64-encoded raw 20 ms mono Opus packets. Use synthetic speech containing “brown fox” and “schöner Tag” respectively. The check decodes the packets, sends the final WAV through the stock router and checks dictionary replacements. Stop the worker and run `pnpm engine stop` afterwards.
