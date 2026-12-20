---
name: provider-nemo
description: >-
  Transcribe short English or German WAV recordings with a local speech recognizer through router::transcribe.
---

# provider-nemo

The speech provider `nemo` serves a local model behind `llm-router`.

## When to Use

For a mono PCM16 WAV recording at 16 or 24 kHz up to 30 seconds long, call `router::transcribe` with `provider: "nemo"`, `audio_base64` and optionally `language` and one `prompt` phrase.

## Boundaries

- Use only authorized audio. The router can store payloads in traces even when the provider disables them.
- The stock router takes a complete file. A client cannot open a live session through it.
- Check the recording on `invalid_audio` and choose a registered model on `unknown_model`.
- Do not call provider functions directly.

## Functions

- `provider::nemo::transcribe` — the router forwards a WAV recording and optional hints and gets back text, model and duration.
- `provider::nemo::on_router_ready` — declare the provider again after the router starts.
