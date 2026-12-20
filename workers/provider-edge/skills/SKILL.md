---
name: provider-edge
description: >-
  Microsoft Edge's free online neural voices behind llm-router: speak text in over 300 voices and about 140 locales, MP3 or Ogg/Opus, with exact durations and per-word timings. Reach for it through router::speak with model edge when you need speech without a paid key.
---

# provider-edge

The speech provider `edge` behind iii's `llm-router`. It turns text into audio in Microsoft Edge's online read-aloud voices, which need no account or key, and lists those voices. Callers use the router's `router::speak` (model `edge`); the router forwards here. The answer says exactly how long the audio plays and, when asked, when each word of the text is spoken.

## When to Use

- Reading text aloud, or making a voice clip, without a paid speech provider: `router::speak` with `model: "edge"` and an Edge voice such as `en-US-AndrewNeural`.
- Captions or highlighting that follow the audio: pass `words: true` for one `{text, start, end}` per word of the input.
- Finding a voice for a language: `provider::edge::voices` with `language` (`de` matches every German locale).

## Boundaries

- It is Microsoft's unpublished service: it can change or stop without notice. Keep another provider after it in any fallback chain.
- Formats are MP3 and Ogg/Opus only; `wav` and `pcm16` come back as MP3, which `mime` says.
- `words` and `characters_billed` come back through `router::speak` only on a router that passes them on; otherwise call `provider::edge::speak` directly for word times.
- Speed is 0.5 to 2. A voice Edge does not list now fails with `UnknownVoice` rather than being spoken in another voice.
- The text goes to Microsoft. Nothing is stored.
- Do not call `provider::edge::refresh_models`, `provider::edge::on_router_ready` or `provider-edge::on-config-change`; the router and the configuration worker do.

## Functions

- `provider::edge::speak` — text to audio in an Edge voice: `{text, voice?, language?, format?, speed?, words?}` in, `{audio_base64, mime, duration_secs, voice, words?}` out. Fails with `UnknownVoice` (pick from `provider::edge::voices`), `InvalidSpeech` (empty text, speed, format, model), `EdgeRefused` (Edge refused the connection, such as a rejected token), `EdgeUnavailable` (unreachable, dropped or quiet after retries) or `NoAudio` (the voice cannot say the text).
- `provider::edge::voices` — Edge's voices now, optionally for one `language`: `{voices: [{id, name, languages, gender, description}]}`.
- `provider::edge::refresh_models` — for the router: reads the voice list again and reconciles the model's languages.
- `provider::edge::on_router_ready` — for the router's ready event: declares the provider again.
