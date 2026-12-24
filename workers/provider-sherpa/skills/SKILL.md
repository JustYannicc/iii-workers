---
name: provider-sherpa
description: >-
  Local speech models on sherpa-onnx: voices (Supertonic 3, Piper, Kokoro, KittenTTS) behind router::speak and Parakeet Ultra behind router::transcribe, and the functions that install, list and remove them. Reach for it to see which local voices exist for a language, or to install a model before using it; speak through router::speak and transcribe through router::transcribe.
---

# provider-sherpa

Runs sherpa-onnx speech models on the engine's machine, without a graphics card or an account, as llm-router's provider `sherpa`. Speaking goes through `router::speak` and transcribing through `router::transcribe`, with a model id from here; this worker's own functions are for choosing and managing the models. Model ids are the names of k2-fsa's `tts-models` and `asr-models` releases (`sherpa-onnx-supertonic-3-tts-int8-2026-05-11`, `vits-piper-de_DE-thorsten-medium`, `kokoro-multi-lang-v1_0`), the same ids other sherpa-onnx apps use. A voice is a speaker of a model, by name (`F1`, `af_heart`, `thorsten`) or number.

## When to Use

- Speaking text with a local, free voice: call `router::speak` with `model` (and `voice`) from here; it reaches `provider::sherpa::speak`.
- Turning a recording into text locally: call `router::transcribe` with `model` `sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8`; it reaches `provider::sherpa::transcribe`.
- Finding a voice for a language: `provider::sherpa::voices` with `language`.
- Installing a model before it is used: `provider::sherpa::models::list` with `language` shows what exists and its size; `provider::sherpa::models::install` fetches it.
- Freeing disk: `provider::sherpa::models::remove`.

## Boundaries

- Audio is WAV or raw 16-bit PCM (`format: "pcm16"`, mime `audio/pcm;rate=<Hz>`); a request for mp3 or opus is answered as WAV, and `mime` says so. `duration_secs` is exact.
- There are no word timings: `words` is never in the answer, even when asked for. Use a provider that gives them when timing matters.
- An install downloads tens to hundreds of megabytes onto the engine's machine. It answers `status: "working"` after `wait_seconds`; call again with the same model to join it, never start a second.
- A model must be installed before it speaks: `not_installed` says which. Unknown voices fail with `unknown_voice`.
- Where models live and which Python runs sherpa-onnx are the machine's environment, not settings; `engine_unavailable` means that setup is missing.

## Functions

- `provider::sherpa::speak` — text to audio on an installed model; what `router::speak` calls. Fails with `reason` `not_installed`, `unknown_voice`, `unknown_model`, `no_text`, `engine_unavailable` or `synthesis_failed`.
- `provider::sherpa::transcribe` — a 16-bit PCM WAV to text and a timed segment per word; what `router::transcribe` calls. Fails with `reason` `invalid_audio`, `not_installed`, `unknown_model`, `engine_unavailable` or `transcription_failed`.
- `provider::sherpa::transcribe_live` — speech to text while it is said, over two streams; what `router::transcribe_live` calls. Fails with `reason` `audio_stopped` when the sound was given up, else as `transcribe`.
- `provider::sherpa::voices` — the installed models' voices with their languages and gender, filtered by `model` and `language`.
- `provider::sherpa::models::list` — every model it can run, with installed, download size, languages, licence and notes; filter by `language`, `family`, `installed`.
- `provider::sherpa::models::install` — download, verify and unpack a model, then tell the router. Answers `done` or `working`; `checksum_mismatch` and `download_failed` mean try again, `installing` that the model is being removed, `disk_failed` that the model folder is not writable.
- `provider::sherpa::models::remove` — delete an installed model; refuses one being installed (`installing`).
- `provider::sherpa::refresh_models` — llm-router's call to re-declare the installed models; not for agents.
- `provider::sherpa::on_router_ready` — llm-router's ready event lands here; not for agents.
- `provider::sherpa::on-model-progress` — the install event: observe it, never call it.

## Observing events

`provider::sherpa::on-model-progress` is called as an install moves on: `stage` is `downloading` (every few seconds, with `received_bytes` of `total_bytes`), `verifying`, `unpacking`, then `installed` or `failed` with `message`. It is not called while nothing observes it.

```ts
worker.registerFunction("speaker::on-model-progress", async ({ input }) => {
  if (input.stage === "installed") {
    await announce(input.model);
  }
  return null;
});
worker.observe(
  { function_id: "provider::sherpa::on-model-progress", capture: ["input"] },
  "speaker::on-model-progress"
);
```
