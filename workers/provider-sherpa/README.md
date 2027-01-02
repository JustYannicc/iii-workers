# provider-sherpa

Local speech for iii's model router, in both directions. It runs [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) models on the machine's processor, no graphics card and no account. For text to speech: Supertonic 3 (31 languages), Piper's voices (several hundred, in dozens of languages), Kokoro and KittenTTS. For speech to text: Moondream's [Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra) (25 languages, recognised by itself). It registers with stock [`llm-router`](https://github.com/iii-hq/workers/tree/main/llm-router) as provider `sherpa`, so `router::speak`, `router::transcribe` and `router::transcribe_live` (and `voice`, which uses all three) can use every model installed here. It also downloads, checks and removes the models.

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
- **A folder for the models.** `SHERPA_MODELS_DIR`, by default `$XDG_DATA_HOME/provider-sherpa/models` (`~/.local/share/…`). Each model takes about its download size again on disk once unpacked: Supertonic 3 needs 129 MB to download and about 140 MB unpacked, a medium Piper voice about 70 MB, Kokoro v1.0 350 MB (130 MB in int8), Parakeet Ultra 672 MB, which comes as it is and needs no room for a bundle beside it.
- **Memory and processor.** A loaded model takes about its size in memory, more while it speaks. `keepLoaded` sets how many voices stay loaded; one speech-to-text model stays loaded beside them. Each request runs on `threads` processor threads. Speaking takes one request at a time and so does listening, and neither waits for the other. Speech that is still being said, and a recording of up to 20 seconds, goes before a longer recording. That one gives way after each of its pieces of up to 30 seconds. It goes on once nobody has dictated for 2 seconds; after 30 seconds of waiting it takes turns with those who dictate. From 120 seconds after it came, a recording takes such turns at once, so that a long one can be done before voice and llm-router give up on it (300 seconds). Several long ones sent together share that time.

## Quickstart

```sh
iii call provider::sherpa::models::install model=vits-piper-de_DE-thorsten-medium
# { "status": "done", "stage": "installed", "model": "vits-piper-de_DE-thorsten-medium", … }   or status working: call again

iii call router::speak '{"model":"vits-piper-de_DE-thorsten-medium","text":"Guten Morgen.","format":"wav"}'
# { "provider": "sherpa", "model": "vits-piper-de_DE-thorsten-medium", "voice": "thorsten", "mime": "audio/wav", "duration_secs": 1.1, "audio_base64": "…" }

iii call provider::sherpa::models::install model=sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8
iii call voice::transcribe path=./note.wav
# with voice's stt.backend set to router and stt.router.model to sherpa::sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8

iii call voice::choices::set for=listening option=service:sherpa live_words=true live_words_from=service:sherpa
# every dictation through voice now shows its words while they are said, in 25 languages

iii call provider::sherpa::voices language=de
# { "voices": [ { "model": "sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "id": "F1", "languages": ["ar", …], "gender": "female", … }, … ] }
```

## Configuration

Entry `default-provider-sherpa` in the default Compose namespace (`provider-sherpa` when started directly); changes apply to the next request.

| Setting | Default | What it does |
| --- | --- | --- |
| `installOnStart` | Supertonic 3 and `vits-piper-de_DE-thorsten-medium` | Models installed when the worker starts and finds them missing, once it has read the stored settings. A model removed with `models::remove` comes back at the next start while it is listed here |
| `defaultModel` | Supertonic 3 | The model a request without one is spoken with |
| `liveSeconds` | 0.8 | How much new speech is waited for before the text so far is read again |
| `threads` | 4 | Processor threads one request may use, at most as many as the machine or its container has processors |
| `keepLoaded` | 2 | Models kept in memory between requests |
| `waitSeconds` | 20 | How long `models::install` waits before answering `working` |

Where models are kept and which Python runs sherpa-onnx are the machine's: `SHERPA_MODELS_DIR` and `SHERPA_PYTHON` in the worker's environment, never settings.

## Functions

| Function | Does | Fails with `reason` |
| --- | --- | --- |
| `provider::sherpa::speak` | `{model?, text, voice?, format?, language?, speed?, words?}` → `{model, voice, audio_base64, mime, sample_rate, duration_secs}`. Called by `router::speak` | `unknown_model`, `not_installed`, `unknown_voice`, `no_text`, `engine_unavailable`, `synthesis_failed` |
| `provider::sherpa::transcribe` | `{model?, audio_base64, mime?, language?, prompt?, terms?}` → `{model, text, segments: [{text, start_secs, end_secs}], duration_secs}`. Called by `router::transcribe` | `invalid_audio`, `unknown_model`, `not_installed`, `engine_unavailable`, `transcription_failed` |
| `provider::sherpa::transcribe_live` | `{model?, audio, sample_rate?, partials, language?, terms?}`, where `audio` is a stream of 16-bit mono PCM and `partials` a stream that gets `{text}` messages → `{model, text, duration_secs}` once `audio` ends. Called by `router::transcribe_live` | `audio_stopped`, `unknown_model`, `not_installed`, `engine_unavailable`, `transcription_failed` |
| `provider::sherpa::voices` | `{model?, language?}` → `{voices: [{model, id, name, languages, gender?}]}` for the installed models | `unknown_model`, `not_installed` |
| `provider::sherpa::models::list` | `{language?, family?, installed?}` → every model it can run: installed, installing, download size, languages, licence, notes | — |
| `provider::sherpa::models::install` | `{model, wait_seconds?}` → `{status: "done" \| "working", stage, received_bytes, total_bytes}`. Call again to join it | `unknown_model`, `installing` (being removed), `download_failed`, `checksum_mismatch`, `unpack_failed`, `disk_failed`, `engine_unavailable` |
| `provider::sherpa::models::remove` | `{model}` → `{model, removed}` | `unknown_model`, `installing`, `remove_failed` |
| `provider::sherpa::refresh_models`, `::on_router_ready` | llm-router's own calls: declare the installed models again | — |

**Voices** are a model's speakers, by name or number: Supertonic's `F1` to `F5` and `M1` to `M5`, Kokoro's `af_heart` and the rest, a Piper voice's own name. They are read from the installed model's own files. Without a `voice`, the first voice that speaks `language` is used.

**Audio** is 16-bit mono at the model's rate (22 050 Hz for most Piper voices, 24 000 for Kokoro and Kitten, 44 100 for Supertonic). It comes as WAV, or raw with `format: "pcm16"`, whose `mime` names the rate (`audio/pcm;rate=24000`), since a caller through the router gets no other field for it. MP3 and Opus would need an encoder whose licence this bundle does not take (LAME is LGPL), so those requests are answered as WAV and `mime` says so, as llm-router's contract allows. `duration_secs` is counted from the samples. sherpa-onnx gives no word timings, so `words` is never in the answer, even when asked for.

**Recordings** are 16-bit PCM WAV with 8,000 to 192,000 samples a second; stereo is mixed to mono. A recording longer than 30 seconds is read in pieces, each cut at the quietest moment in its last 10 seconds. `segments` holds one entry per word, since llm-router passes a segment's times on and drops any other field. The words joined by spaces are `text`. At most 100 MB of sound is unpacked at once, about 50 minutes as `voice` sends it, or one longer recording; what is beyond that waits as it was sent. So short recordings are read beside one of up to about 50 minutes. One that waits is passed by at most 8 others that need room too. Continuous loud speech can still be cut inside a word. `language` and `prompt` are accepted for the router and not used. Without a `model`, the first installed speech-to-text model is used.

**Names and phrases.** Both transcription functions take an optional `terms` list of strings, most important first. For example, `["Brisk Thimble", "ship it"]` asks Parakeet to favour those words when decoding this recording or live stream. It can still miss a name or hear one nobody said. The worker sends no list to a service, writes no hotwords file and keeps no terms between requests. The router and other callers have their own tracing policies.

Whitespace becomes one space. The first 100 distinct spellings ignoring case count, each up to 60 characters and one to five runs of letters or digits. A control character, `/`, `:`, the BPE word marker `▁` or a character outside the model alphabet rules a term out. Missing or incompatible `bpe.vocab` alongside `tokens.txt` leaves recognition unchanged. With no usable terms the worker uses its usual greedy decoder.

With terms, [sherpa-onnx 1.13.8's NeMo recognizer](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/sherpa-onnx/csrc/offline-recognizer-transducer-nemo-impl.h#L50-L68) uses `modified_beam_search` with two paths, `modeling_unit="bpe"` and the model's own vocabulary. [Each stream gets its own graph](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/sherpa-onnx/csrc/offline-recognizer-transducer-nemo-impl.h#L118-L153). The [TDT decoder](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/sherpa-onnx/csrc/offline-transducer-modified-beam-search-nemo-decoder.cc#L245-L291) boosts matching tokens before pruning, with a score of 1.5. It runs the decoder and joiner per path. Switching between greedy and beam drops the old recognizer before loading another, so switching costs a cold load. Changing just the list reuses the model.

**Speech while it is said.** Parakeet reads whole sentences only, so what was said so far is read again after every `liveSeconds` of new speech, or as soon as the last reading ended when that takes longer. Each `{text}` replaces the one before and can change its words ("halb 91" becomes "halb neun"); it leaves out the closing full stop, which the model puts after every reading. The answer is a reading of the whole sentence, so it is as good as a recording's. After 20 seconds the text of what came before a quiet moment is settled and not read again. Silence and a hum give no text, and noise hardly ever. Sound that never had a word is not read again, but for its last 2 seconds, or all of it when a word began right at the cut before it. The model can read nothing where it read a word before, once a pause follows the word: a word that two readings had stays, unless it fell right on the cut after 20 seconds and no more was said. A `partials` reader that is slow or gone does not hold the sound back. Sound that is given up has no answer and is not read any further; a reading under way ends unheard. When a call fails after some text was settled, that text is the last message and the error says up to which second it goes. The first call after a start also loads the model, about 2 seconds on two server processors; a caller that waits less long still gets its text through `router::transcribe`.

With `threads` 2 on two processors, a reading of five seconds of speech takes 0.4 to 0.7 s on AMD EPYC machines and about 2.5 s on Intel Xeon ones; twenty seconds take 0.9 to 2 s and 3.2 to 3.9 s. The final text comes about one reading after the last sound, up to two when one was under way. A recording, live words and both default voices at work at once peak at 3 GB, with four recordings of 40 minutes at 3.2 GB (a Linux container on ARM); give a container 4 GB. `pnpm --filter provider-sherpa live <file.wav>…` dictates recordings through stock `voice` on a scratch engine and prints when each text came.

**Languages.** Supertonic takes the text's language (`language`), or decides itself when it is not one of its 31. Kokoro v1.0 reads English (its British voices with the British lexicon, the rest with the American one) and Chinese from its lexicons, and its Spanish, French, Hindi, Italian, Japanese and Portuguese voices through espeak-ng.

Failures of the three functions the router calls start with iii's own code where one fits: `provider/voice_not_found` for `unknown_voice`, which makes stock `voice` tell the person that the voice is gone, `provider/invalid_input` for `no_text` and `invalid_audio`, `provider/upstream_transient` for `engine_unavailable`. A model that is not installed has none, since `provider/not_configured` would ask for a key.

## Events

- `provider::sherpa::on-model-progress`: an install downloading (every few seconds), verifying, unpacking, and ending `installed` or `failed` with `message`. Raised only while something observes it, at least once each; it carries no id, so the newest event of a model is where its install stands.

## Install, step by step

The bundle is downloaded from the release, through a `.part` file a broken download resumes from, and its SHA-256 is checked against the digest GitHub lists for the release. Python's `tarfile` unpacks it with its `data` filter, which refuses anything that would land outside the folder. It goes into place only once it is whole, marked with `.provider-sherpa-installed`. A restarted worker forgets an install under way, and the next call resumes its download. The catalog (`src/catalog.json`) is written from the release by `pnpm --filter provider-sherpa catalog`.

Parakeet Ultra comes file by file instead, from an address with a commit in it, each file checked against its own SHA-256 in the catalog. The release has replaced that bundle under the same name several times, and a pin on the bundle failed with `checksum_mismatch` each time. A model that is installed already stays as it is.

## Permissions

`speak`, `transcribe`, `voices` and `models::list` change nothing. `models::install` and `models::remove` change only this worker's model folder: disk and bandwidth on its machine, nobody else's things (`onBehalf: "nobody_else"`). The router's own calls are denied to agents. The event is private: only the worker raises it, and a chat may observe it. See `iii-permissions.yaml`.

## Observability

Each call is one wide event. It holds the model, the voice, the text's length (never the text), the audio's length, the time sherpa-onnx took, the real-time factor and the time to the first audio. A transcription's event holds the same without voice or first audio. Function payloads stay out of traces (`iii-effect/private`): what is spoken or heard is a person's words. Other workers a recording passes through have their own tracing.

## Measuring terms

With the pinned Python packages installed, run `python/.venv/bin/python eval/terms/measure.py out` on Linux. It downloads about 801 MB to a temporary folder, checks the catalog sizes and SHA-256 digests, then runs the worker's own synthesis and transcription code with two CPU threads. No engine or microphone is needed. `python3 eval/terms/test_score.py` checks the scoring without models.

Supertonic 3 voices F1 and M1 each read English and German. The 80 invented sentences include 32 project mentions, eight skill phrases and 40 controls. All three conditions read the same WAV files, with no terms, the same 18 terms or those 18 plus 82 distractors. Synthesis can vary across runs. This checks synthetic dictation, including confusion between “Harbor” and “harbour”. It cannot predict accuracy on a particular microphone.

`out/measurements.json` holds the references, transcripts, timings and peak resident memory. `out/summary.md` counts exact whole-word spellings including case, controls containing any of the 100 terms ignoring case, and controls changed from the first reading including punctuation. Word error rate uses lowercase alphanumeric words, aligns the full sentence and excludes edits on the target and insertions inside it. Each condition starts in a fresh process. Seconds per minute of speech cover warm transcription, with the first cold reading and decoder switches reported separately.

Both lists must gain at least four correct targets out of 40, change at most one control out of 40 and take at most twice as long per minute as greedy decoding. The last line says `PASS` or `FAIL`. Either means the measurement ran.

Measured on a GitHub runner on 2 January 2027: 25 of 40 targets right without terms, 31 with 18 terms and 32 with 100. No control changed in either, and a minute of speech took 2.8 to 2.9 s in all three. Most of the gain was in English; the German sentences hardly changed, and one name came out wrong with terms that was right without. The voices were synthetic.
