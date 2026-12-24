# provider-sherpa

Local speech for iii's model router, in both directions. It runs [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) models on the machine's processor, no graphics card and no account. For text to speech: Supertonic 3 (31 languages), Piper's voices (several hundred, in dozens of languages), Kokoro and KittenTTS. For speech to text: Moondream's [Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra) (25 languages, recognised by itself). It registers with stock [`llm-router`](https://github.com/iii-hq/workers/tree/main/llm-router) as provider `sherpa`, so `router::speak` and `router::transcribe` (and `voice`, which uses both) can use every model installed here. It also downloads, checks and removes the models.

It also declares `supports_voice_listing` beside `supports_model_listing`, serves `provider::sherpa::voices` and takes `words`, for a router that lists providers' voices and asks for word timings; today's `llm-router` ignores them.

Model ids are the names of k2-fsa's [`tts-models`](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models) and [`asr-models`](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) releases, such as `sherpa-onnx-supertonic-3-tts-int8-2026-05-11`. Other sherpa-onnx apps use the same names, so one id means one model everywhere.

## Install

```sh
iii call compose::add worker=provider-sherpa
```

It needs iii's `llm-router` to be reached through `router::speak`, and iii's `state` worker for the router's registration token.

**What the machine needs.** sherpa-onnx is a C++ library. The worker drives its Python binding through a small program it ships (`python/run.py`), so the machine must be able to run it:

- **Python and packages.** A Python 3.12 with the packages of `python/requirements.txt`: `sherpa-onnx` 1.13.8 and `sherpa-onnx-core` 1.13.8, with `numpy`, each pinned to a version and its SHA-256. With [`uv`](https://docs.astral.sh/uv/), `pnpm --filter provider-sherpa python` makes it in `python/.venv`, which is where the worker looks by default. A bundle installed from the registry has no virtual environment, so make one beside it: `uv venv --python 3.12 <dir> && uv pip sync --python <dir>/bin/python --require-hashes python/requirements.txt`. Then set `SHERPA_PYTHON=<dir>/bin/python` in the worker's environment. Wheels exist for Linux on x86-64 and ARM64 and for macOS. Nothing is fetched when the worker starts.
- **Why 1.13.8.** It is the last sherpa-onnx with espeak-ng. Piper, KittenTTS and Kokoro's languages other than English and Chinese read text through it, and 2.0 removed it.
- **A folder for the models.** `SHERPA_MODELS_DIR`, by default `$XDG_DATA_HOME/provider-sherpa/models` (`~/.local/share/…`). Each model takes about its download size again on disk once unpacked: Supertonic 3 needs 129 MB to download and about 140 MB unpacked, a medium Piper voice about 70 MB, Kokoro v1.0 350 MB (130 MB in int8), Parakeet Ultra 487 MB to download and about 670 MB unpacked.
- **Memory and processor.** A loaded model takes about its size in memory, more while it speaks. `keepLoaded` sets how many voices stay loaded; one speech-to-text model stays loaded beside them. Each request runs on `threads` processor threads. Speaking takes one request at a time and so does transcribing, and neither waits for the other.

## Quickstart

```sh
iii call provider::sherpa::models::install model=vits-piper-de_DE-thorsten-medium
# { "status": "done", "stage": "installed", "model": "vits-piper-de_DE-thorsten-medium", … }   or status working: call again

iii call router::speak '{"model":"vits-piper-de_DE-thorsten-medium","text":"Guten Morgen.","format":"wav"}'
# { "provider": "sherpa", "model": "vits-piper-de_DE-thorsten-medium", "voice": "thorsten", "mime": "audio/wav", "duration_secs": 1.1, "audio_base64": "…" }

iii call provider::sherpa::models::install model=sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8
iii call voice::transcribe path=./note.wav
# with voice's stt.backend set to router and stt.router.model to sherpa::sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8

iii call provider::sherpa::voices language=de
# { "voices": [ { "model": "sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "id": "F1", "languages": ["ar", …], "gender": "female", … }, … ] }
```

## Configuration

Entry `default-provider-sherpa` in the default Compose namespace (`provider-sherpa` when started directly); changes apply to the next request.

| Setting | Default | What it does |
| --- | --- | --- |
| `installOnStart` | Supertonic 3 and `vits-piper-de_DE-thorsten-medium` | Models installed when the worker starts and finds them missing, once it has read the stored settings. A model removed with `models::remove` comes back at the next start while it is listed here |
| `defaultModel` | Supertonic 3 | The model a request without one is spoken with |
| `threads` | 4 | Processor threads one request may use |
| `keepLoaded` | 2 | Models kept in memory between requests |
| `waitSeconds` | 20 | How long `models::install` waits before answering `working` |

Where models are kept and which Python runs sherpa-onnx are the machine's: `SHERPA_MODELS_DIR` and `SHERPA_PYTHON` in the worker's environment, never settings.

## Functions

| Function | Does | Fails with `reason` |
| --- | --- | --- |
| `provider::sherpa::speak` | `{model?, text, voice?, format?, language?, speed?, words?}` → `{model, voice, audio_base64, mime, sample_rate, duration_secs}`. Called by `router::speak` | `unknown_model`, `not_installed`, `unknown_voice`, `no_text`, `engine_unavailable`, `synthesis_failed` |
| `provider::sherpa::transcribe` | `{model?, audio_base64, mime?, language?, prompt?}` → `{model, text, segments: [{text, start_secs, end_secs}], duration_secs}`. Called by `router::transcribe` | `invalid_audio`, `unknown_model`, `not_installed`, `engine_unavailable`, `transcription_failed` |
| `provider::sherpa::voices` | `{model?, language?}` → `{voices: [{model, id, name, languages, gender?}]}` for the installed models | `unknown_model`, `not_installed` |
| `provider::sherpa::models::list` | `{language?, family?, installed?}` → every model it can run: installed, installing, download size, languages, licence, notes | — |
| `provider::sherpa::models::install` | `{model, wait_seconds?}` → `{status: "done" \| "working", stage, received_bytes, total_bytes}`. Call again to join it | `unknown_model`, `installing` (being removed), `download_failed`, `checksum_mismatch`, `unpack_failed`, `disk_failed`, `engine_unavailable` |
| `provider::sherpa::models::remove` | `{model}` → `{model, removed}` | `unknown_model`, `installing`, `remove_failed` |
| `provider::sherpa::refresh_models`, `::on_router_ready` | llm-router's own calls: declare the installed models again | — |

**Voices** are a model's speakers, by name or number: Supertonic's `F1` to `F5` and `M1` to `M5`, Kokoro's `af_heart` and the rest, a Piper voice's own name. They are read from the installed model's own files. Without a `voice`, the first voice that speaks `language` is used.

**Audio** is 16-bit mono at the model's rate (22 050 Hz for most Piper voices, 24 000 for Kokoro and Kitten, 44 100 for Supertonic). It comes as WAV, or raw with `format: "pcm16"`, whose `mime` names the rate (`audio/pcm;rate=24000`), since a caller through the router gets no other field for it. MP3 and Opus would need an encoder whose licence this bundle does not take (LAME is LGPL), so those requests are answered as WAV and `mime` says so, as llm-router's contract allows. `duration_secs` is counted from the samples. sherpa-onnx gives no word timings, so `words` is never in the answer, even when asked for.

**Recordings** are 16-bit PCM WAV with 8,000 to 192,000 samples a second; stereo is mixed to mono. A recording longer than 30 seconds is read in pieces, each cut at the quietest moment in its last 10 seconds. `segments` holds one entry per word, since llm-router passes a segment's times on and drops any other field. The words joined by spaces are `text`. Continuous loud speech can still be cut inside a word. `language` and `prompt` are accepted for the router and not used. Without a `model`, the first installed speech-to-text model is used.

**Languages.** Supertonic takes the text's language (`language`), or decides itself when it is not one of its 31. Kokoro v1.0 reads English (its British voices with the British lexicon, the rest with the American one) and Chinese from its lexicons, and its Spanish, French, Hindi, Italian, Japanese and Portuguese voices through espeak-ng.

## Events

- `provider::sherpa::on-model-progress`: an install downloading (every few seconds), verifying, unpacking, and ending `installed` or `failed` with `message`. Raised only while something observes it, at least once each; it carries no id, so the newest event of a model is where its install stands.

## Install, step by step

The bundle is downloaded from the release, through a `.part` file a broken download resumes from, and its SHA-256 is checked against the digest GitHub lists for the release. Python's `tarfile` unpacks it with its `data` filter, which refuses anything that would land outside the folder. It goes into place only once it is whole, marked with `.provider-sherpa-installed`. A restarted worker forgets an install under way, and the next call resumes its download. The catalog (`src/catalog.json`) is written from the release by `pnpm --filter provider-sherpa catalog`.

## Permissions

`speak`, `transcribe`, `voices` and `models::list` change nothing. `models::install` and `models::remove` change only this worker's model folder: disk and bandwidth on its machine, nobody else's things (`onBehalf: "nobody_else"`). The router's own calls and the event are denied to agents. See `iii-permissions.yaml`.

## Observability

Each call is one wide event. It holds the model, the voice, the text's length (never the text), the audio's length, the time sherpa-onnx took, the real-time factor and the time to the first audio. A transcription's event holds the same without voice or first audio. Function payloads stay out of traces (`iii-effect/private`): what is spoken or heard is a person's words. Other workers a recording passes through have their own tracing.
