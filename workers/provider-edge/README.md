# provider-edge

Microsoft Edge's online read-aloud voices (the service behind Edge's "Read aloud", which the `edge-tts` Python library also uses) as a speech provider behind iii's [`llm-router`](https://github.com/iii-hq/workers/tree/main/llm-router). Callers never name this worker: they call the router's `router::speak` with model `edge` or provider `edge`, and the router forwards to `provider::edge::speak`. No account and no key: the service is free and public. Over 300 neural voices in about 140 locales; MP3 or Ogg/Opus; the exact duration of every answer, and on request the time each word is spoken.

## Install

```sh
iii call compose::add worker=llm-router
iii call compose::add worker=provider-edge
```

It needs iii's `llm-router` and network access from the worker's machine to `speech.platform.bing.com` on port 443 (WebSocket and HTTPS). Nothing else: no secret, no key, no volume.

## Quickstart

```sh
iii call router::speak model=edge text="Hello there, world." voice=en-US-AndrewNeural
# { "provider": "edge", "model": "edge", "voice": "en-US-AndrewNeural", "mime": "audio/mpeg",
#   "audio_base64": "…", "duration_secs": 1.92 }

iii call provider::edge::voices language=de
# { "voices": [ { "id": "de-DE-TanjaNeural", "name": "Tanja", "languages": ["de-DE"], "gender": "female", … }, … ] }
```

Call the router, not the provider, from anything you build: the router picks the provider from the model, and a later provider for the same job then slots in behind the same function. `provider::edge::speak` and `provider::edge::voices` can be called directly to test this worker alone.

`router::speak` carries `duration_secs` through on every llm-router release. `words` (in and out) and `characters_billed` reach the caller only through a router that passes them on; one that does not leaves word times out. Call `provider::edge::speak` directly for them on such a router.

## Configuration

Entry `default-provider-edge` in the default Compose namespace (`provider-edge` when started directly). Change it with `configuration::set` (or by editing the engine's `config/default-provider-edge.yaml`); the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `languageVoices` | `{}` | The voice for a request that names a language and no voice, by language or locale: `{ "en": "en-US-AndrewNeural", "de-CH": "de-CH-LeniNeural" }`. A locale wins over its language |
| `fallbackVoice` | `en-US-EmmaMultilingualNeural` | The voice for a request with neither a voice nor a language Edge has |
| `mp3Bitrate` | `48` | MP3 at 48 or 96 kbit/s: the higher sounds clearer and sends twice the bytes |
| `attempts` | `3` | How many times one request goes to Edge before it fails, 1 to 6, waiting longer between each |
| `silenceSeconds` | `20` | How long Edge may stay quiet during a request before that attempt is given up |
| `voiceListHours` | `24` | How long Edge's voice list is kept before it is read again |

```json
{
  "id": "provider-edge",
  "value": {
    "languageVoices": { "en": "en-US-AndrewNeural", "de": "de-DE-TanjaNeural" }
  }
}
```

A request without a voice takes the language's voice from `languageVoices`, else Edge's first voice in the language's home locale (`de` → `de-DE`, `en` → `en-US`), else its first voice in the language, else `fallbackVoice`.

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `provider::edge::speak` | `{model?, text, voice?, format?, language?, speed?, words?}` → `{model, voice, audio_base64, mime, duration_secs, characters_billed, words?}` | `UnknownVoice`, `InvalidSpeech`, `EdgeRefused`, `EdgeUnavailable`, `NoAudio` |
| `provider::edge::voices` | `{model?, language?}` → `{voices: [{id, name, languages, gender, description}]}`; `en` matches `en-US` and `en-GB` | `EdgeRefused`, `EdgeUnavailable` |
| `provider::edge::refresh_models` | Reads the voice list again and tells the router which languages model `edge` speaks; the router calls it | `EdgeRefused`, `EdgeUnavailable` |
| `provider::edge::on_router_ready` | Declares the provider to the router again; the target of the worker's observer of `router::on-ready` |  |

The router sends `null` for every field its caller left out; each is taken as absent.

- **`format`**: `mp3` (default) or `opus`, an Ogg/Opus file remuxed from the WebM Edge sends (no re-encoding). Edge offers no PCM, so `wav` and `pcm16` are answered as MP3, which `mime` says, as the router's contract allows. Anything else is `InvalidSpeech`.
- **`speed`**: 0.5 to 2, sent as SSML's rate; Edge does nothing beyond that range, so a speed outside it is `InvalidSpeech`.
- **`duration_secs`**: read from the audio itself: MP3 frames counted, or Opus samples less the stream's pre-skip. It is what a decoder plays.
- **`words`**: with `words: true`, one entry per word of the input text split on whitespace, same count and order, each `{text, start, end}` in seconds from the start of the returned audio. Edge reports the words it speaks; they are matched to the input by their letters and digits, so punctuation stays on its word, and a word Edge does not speak (a dash) gets the gap between its neighbours. A wrap of Edge's 32-bit offsets, past 429 s of one part, is undone; one part of 367 s was seen with no wrap.
- **`characters_billed`**: always 0.
- **`voice`**: an Edge id such as `en-US-AndrewNeural`, case aside. A voice Edge does not list is `UnknownVoice`: Edge still answers some ids it has taken off its list, but in another voice, so the worker refuses rather than speak in someone else's. When no list has been read yet, a named voice is checked only by the form of an Edge id.

Text longer than one request to Edge (4096 bytes once escaped) is spoken in several, cut at whitespace, and put back together as one file; word times and the duration follow the audio of each part.

### Failures

Each failure says what happened in its `message`, built from its fields; the text spoken is never in it.

| Failure | Means | What to do |
| --- | --- | --- |
| `EdgeRefused` | Edge refused the connection: `token rejected, even with the clock corrected (HTTP 403)`, `token rejected (HTTP 403)` when its answer had no Date, or another HTTP status in `status` | A token rejected after the clock was corrected means Edge changed its handshake again: update this worker |
| `EdgeUnavailable` | Edge could not be reached, dropped the connection, or went quiet, on every attempt; `reason` says which | Try again later, or fall back to another provider |
| `NoAudio` | Edge finished without audio | The voice cannot say this text; try another voice |
| `UnknownVoice` | The voice is not on Edge's list now | Pick one from `provider::edge::voices` |
| `InvalidSpeech` | Empty text, a speed outside 0.5 to 2, an unknown format, or a model other than `edge` | Fix the request |

Edge's online service is not a published API: Microsoft can change or close it without notice, as it did in October 2026, when it started asking for a new kind of token (`Sec-MS-GEC` version 2). Keep a second provider in any chain that starts with Edge.

## How it works

Each request is one WebSocket to `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1`, carrying a configuration frame (the output format, word boundaries on) and an SSML frame (the voice, the rate, the escaped text); Edge answers with audio frames, `audio.metadata` frames holding word boundaries, and `turn.end`. The token in the address is computed from the current time, as the Edge browser computes it; the algorithm is ported from [edge-tts](https://github.com/rany2/edge-tts) 7.4.2, and the tests hold it to the values edge-tts produces. A refused token corrects the clock from the Date of Edge's answer and is tried once more, beyond `attempts`, as edge-tts does. The voice list comes from `…/readaloud/voices/list` over HTTPS with the same token, within 8 s (under the router's 10 s), with one more try after a 429 or 5xx. When it cannot be read, the last list read still answers; a failed read is remembered for 30 s, so requests arriving meanwhile do not each wait for it. A request that names a voice while no list has ever been read is checked only by the voice id's form.

A dropped connection, a quiet service, a network failure or an HTTP 429 or 5xx is tried again, after 0.4 s, then 0.8 s, and so on, up to `attempts`; nothing is returned until a part is whole, so a retry never repeats audio. One request takes at most 110 s from start to answer, the voice list included, under the router's 120 s.

The worker registers with the router the way iii's own provider workers do: `router::provider::register` at start and on every `router::on-ready`, the registration token kept in iii's `state` under the scope `provider-edge`, and `router::models::reconcile` with the languages its voices speak. It declares `supports_voice_listing`, so a router that lists voices asks `provider::edge::voices`; an older router ignores the flag.

## What leaves the machine

The text of every `speak` call goes to Microsoft's service, with the voice and the rate; nothing else does, and no account is involved. The worker keeps its function payloads out of the engine's traces (`iii-effect/private`), and its wide events carry the text's length, the voice and the timings, never the text.

## Permissions

`provider::edge::voices` only reads Edge's list. `provider::edge::speak` is not read-only: every call sends its text to Microsoft, so a grant of read-only access does not cover it. It costs nothing and reaches no person (`onBehalf: "nobody_else"`). Agents should call `router::speak` rather than either. `provider::edge::refresh_models` and `provider::edge::on_router_ready` are for the router, and `provider-edge::on-config-change` for the configuration worker; agents may not call them.

## Tests

`pnpm test` runs everything against a stand-in for Edge's service on loopback (`tests/fake-edge.ts`), speaking the same protocol: refusals, dropped and quiet connections, turns without audio, long texts in several parts, MP3 and WebM audio. `PROVIDER_EDGE_LIVE=1 pnpm test` adds one test against Microsoft's real service.
