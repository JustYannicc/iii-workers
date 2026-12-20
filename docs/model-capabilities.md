# What each model can take, and what may leave: proposed contract

Status: **proposed, not built.** This is the text the gateway, the worker that prepares media for models (`media`), the workers that send it to a model (Watching, the briefings), the speech layer and Account Pools agree on before any code is written.

- **When it is built,** each part moves to the README of the worker that carries it and this file goes.
- **Evidence only.** Every "yes" below names a source: a vendor's published page, or a repository path at a commit. Where there is none, the answer is `unknown`. Nothing here was learned by sending a model a request.

## Scope

Three things, which every caller that hands a model more than text needs together:

1. **What a model can take.** For each provider and model: text, images, audio, video, and files (bytes such as a PDF, or a reference the provider resolves). Read from the model stack, never assumed from a model's name.
2. **What may leave.** A setting the person sees, checked before media or a file leaves a device or the server, and again before each fallback. `unknown` or `denied` keeps the media where it is.
3. **What it costs, counted once.** Usage in its own units (model tokens, media seconds, speech characters), as the provider reports it, with no content in the accounting.

**Out of scope:** what a prompt's text may say (that is each worker's own business and its README's), images in harness tool results (harness caps them already), and budgets (the token plan's).

## Words

- **Input kind:** `text`, `image`, `audio`, `video` or `file`. A `file` is a document's bytes (a PDF) or a reference to one that the provider resolves (a provider file id, a URL the provider fetches). An image or a recording sent as a provider file id is still `image`, `audio` or `video`; the reference is how it travels, not what it is.
- **The stack:** iii's `llm-router`, the provider worker serving the call, and, for clients outside iii, the gateway's front door and the proxy behind it.
- **Leaves:** passes beyond the device or the server where it is held, to anyone else: a model vendor, or a proxy account that forwards to one. Media sent from a device to the person's own server leaves the device; media sent from the server to a vendor leaves the server.
- **Derived text:** text made from media, such as a transcript or a description. It is not the media, and the setting says separately whether it may leave.

## 1. What a model can take

### Two answers, both needed

A model takes an input kind through iii only when two things are true:

- **The vendor documents it** for that model, on a page this contract can cite.
- **The stack passes it** at the versions running: the router has a part for it, the serving provider maps it, and the gateway relays it.

The effective answer per input kind:

| vendor documents | stack passes | effective |
| ---------------- | ------------ | --------- |
| yes              | yes          | `yes`     |
| no               | anything     | `no`      |
| anything         | no           | `no`      |
| otherwise        |              | `unknown` |

`unknown` is treated as `no` by every caller. Nothing is ever sent to find out.

### Where a caller reads it

From the model stack, by model id, at the time of the call:

- **Inside iii:** `router::models::get` for the model. Today its only media field is `supports_vision`. `router::models::supports` answers `false` alike for a model it does not know, a capability it does not know and an absent flag ([queries.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/llm-router/src/catalog/queries.rs#L124-L141); its published description says otherwise), so it cannot tell `no` from `unknown`: a caller reads the entry and treats a missing field as `unknown`. Even a present `supports_vision` may be a provider's guess from a model family. The fields below are what the catalog would add (see [What changes upstream](#what-changes-upstream)).
- **Through the front door:** the proxy's model list (`GET /v1/models`) names models but no input kinds. Until it does, a front-door client treats every kind but `text` as `unknown` unless this contract's table says otherwise for that exact model id.

**Never from a name.** A model id that contains `vision`, `audio` or `omni`, or a family a vendor markets as multimodal, says nothing here. A healthy quota says nothing about media either: the metered Gemini example accepts only `gemini-3.6-flash` and excludes media on the wire ([GEMINI.md](https://github.com/JustYannicc/iii-workers/blob/43dd8b206360c4b8733669e2162ebd3a4632f4e5/examples/cliproxy/GEMINI.md#transport)).

### The catalog entry (proposed fields)

```
inputs: {
  text:  "yes",
  image: "yes" | "no" | "unknown",
  audio: "yes" | "no" | "unknown",
  video: "yes" | "no" | "unknown",
  file:  "yes" | "no" | "unknown",
}
routes?: {
  "<route>": {                       // the vendor endpoint: chat_completions, responses, messages, …
    request_limits?: { max_bytes?, max_items?, conditions? },   // across the whole request
    <kind>: {
      "<transport>": {               // inline | provider_file | url | tool_only
        supported: "yes" | "no" | "unknown",
        limits?:   { max_bytes?, max_seconds?, max_pages?, max_count?, formats?, conditions? },
        evidence:  [ { kind: "vendor_doc" | "vendor_api" | "source", ref, read_at } ],
      },
    },
  },
}
// conditions: a limit that holds only in some case, as the page states it
// ("8,000 px a side; stricter above 20 images"), with the same evidence
```

- **A kind's `yes` does not pick a transport.** Inline bytes, a provider upload and its file id, a URL the provider fetches, and a read only a provider tool can make are separate answers per kind and route, each with its own limits. A local storage key is not a provider file id. An unknown transport, or a file not shown to fit the limits (its own, its route's request-wide ones and any condition that applies), means no raw transfer.
- **Who fills it:** the provider worker, from the vendor's own model listing where it publishes input kinds, else from the provider's documented table with its `evidence`. A provider that fills nothing leaves every kind but `text` absent, which reads as `unknown`.
- **`stack passes` is declared per mapping, backed by tests.** A request schema cannot prove a provider maps a kind: `provider-deepseek`'s registered schema accepts image and file blocks ([golden schema](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-deepseek/tests/golden/schemas/provider.deepseek.stream.json#L193)) while its mapper replaces images with a marker and drops files ([messages.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-deepseek/src/wire/messages.rs#L62-L69)). So a provider declares, per kind and transport, that it maps it, with a test that shows the mapping; the serving worker publishes that declaration in its own function registration, so the router reads it from the function serving each attempt and an older build behind the same provider declaration, whose registration lacks it, is refused rather than sent media it would drop. [iii-hq/workers#2411](https://github.com/iii-hq/workers/pull/2411) (open, not merged) proposes the same per-attempt read for `tool_choice`, from the registered request schema; for media the schema is not enough, for the reason above.

### What the stack passes today

Read at [iii-hq/workers `a13a9d247`](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704), 20 December 2026. No release since `llm-router` 1.7.1 changed any of it.

- **The router's parts** ([content.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/llm-router/src/types/content.rs#L4-L53)): text, an image as base64 bytes, and a `file` block that names an attachment but carries no bytes and no address. No audio or video part. The router checks message shape only; a provider decodes the blocks, so an audio or video part is refused there as `provider/invalid_request`.
- **The catalog** ([model.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/llm-router/src/types/model.rs#L94-L172)): `supports_vision`, token limits, and for speech models their modality, languages and streaming. No input kinds, formats, or media size, count or duration limits.
- **harness** turns a file into a text note that names `session::read-attachment`; images keep their bytes ([router.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/harness/src/clients/router.rs#L35-L113)).
- **The only audio route** is `router::transcribe` (speech to text), served by `provider-elevenlabs` and `provider-sarvam`.

| Provider (version at that commit) | Passes to the model | Where its catalog's image flag comes from |
| --- | --- | --- |
| openai 1.3.13 | text, image (Chat Completions and Responses) | curated families; discovery drops ids with `audio`, `realtime`, `transcribe`, `image` |
| openai-codex 0.5.15 | text, image | the service's `input_modalities`, reduced to an image flag |
| anthropic 1.4.2, claude-code 0.9.2 | text, image; a file is dropped | the service's `capabilities.image_input`; claude-code also has a curated fallback marking vision ([curated.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-claude-code/src/curated.rs#L13-L38)) |
| xai 1.4.10 | text, image | curated families; discovery drops ids with `image`, `video`, `audio` |
| gemini 0.2.4 | text, image (an unsupported image type becomes an omission note) | curated, defaulting to yes; discovery drops `-audio`, `-live`, `-tts`, `omni` |
| openrouter 0.2.9 | text, image | the service's `architecture.input_modalities`, reduced to an image flag |
| github-copilot, kimi, llamacpp, opencode-go, zai, command-code | text, image | the service's metadata, a curated table, or unset |
| antigravity 0.3.3 | text, image; a file becomes an omission note | a name rule |
| deepseek 0.2.7 | text only; an image becomes an omission note | curated |
| sarvam 0.2.7 | chat: text, and image bytes sent as `image_url` although its curated chat models are marked without vision ([messages.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-sarvam/src/wire/messages.rs#L40-L67), [curated.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-sarvam/src/curated.rs#L119)); also speech to text and text to speech | curated |
| elevenlabs 0.2.4 | speech only: speech to text, text to speech | curated |

So today: **in a model's chat input, `image` is the only media kind any path passes, and `audio`, `video` and `file` are `no` for every model through iii**, whatever the vendor documents. The transcription route is separate: it takes audio and sends it to its speech provider, which is media leaving the server (see [What only the person decides](#what-only-the-person-decides)). Where a catalog flag disagrees with the vendor's page, the vendor's page wins and the flag is a defect: `provider-xai` marks `grok-4.3` without vision, and [its model card](https://docs.grok.com/developers/models/grok-4.3.md) lists image input.

### What vendors document

Public pages read on 20 December 2026. These say what a vendor accepts, not what iii passes.

| Vendor | Documented inputs | Documented per model? | Limits documented | Sources |
| --- | --- | --- | --- | --- |
| OpenAI | Responses: image (URL, base64, file id), file (bytes, file id, URL; PDFs with page images on vision models). Chat Completions: image, `input_audio` (WAV, MP3, per the [Chat Completions reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create.md)), PDF file. GPT-6.3 Astra: audio in Responses (WAV, MP3, M4A, WebM, OGG, PCM); video only through the `video_read` tool and a video file reference, no native video block | yes: model cards list input kinds; 6.2 Astra, 6.2 Sol, 6.1 Terra, 6.1 Sol list text and image, audio and video unsupported | each file under 50 MB, and 50 MB for all files in a request; 6.3 Astra audio 20 min per recording, 100 MiB uploaded, 50 MiB inline, 64 MiB decoded per request | [file inputs](https://developers.openai.com/api/docs/guides/file-inputs.md), [vision](https://developers.openai.com/api/docs/guides/images-vision.md), [audio understanding](https://developers.openai.com/api/docs/guides/audio-understanding.md), [video understanding](https://developers.openai.com/api/docs/guides/tools-video-understanding.md), [models](https://developers.openai.com/api/docs/models.md) |
| Anthropic | image (base64, URL, file id), PDF in a `document` block, plain-text documents through the Files API. Audio and video: not documented | images and PDFs: all current models, as a general statement | first-party API: image 10 MB encoded, 8,000 px a side (stricter above 20 images in a request; 3,000 px recommended for portability), 100 or 600 per request by context size; PDF 600 pages (100 below 1M context); request 128 MB | [vision](https://platform.claude.com/docs/en/build-with-claude/vision.md), [PDF](https://platform.claude.com/docs/en/build-with-claude/pdf-support.md), [files](https://platform.claude.com/docs/en/build-with-claude/files.md) |
| xAI | image (HTTPS URL or data URL: JPEG, PNG, WebP, ICO); file by URL or file id, only with server-side agentic tools. Audio and video into chat models: not documented | image: per model card (4.3, 4.5, 4.6, 4.7 and the 4.20 variants); files: shown for 4.7 only | image 25 MiB; upload 512 MB | [images](https://docs.grok.com/developers/model-capabilities/images/understanding.md), [files](https://docs.grok.com/developers/model-capabilities/files/chat-with-files.md), [managing files](https://docs.grok.com/developers/files/managing-files.md), model cards |
| Google Gemini | text, image, audio, video, documents (PDF, Office, OpenDocument); inline bytes, uploaded file URI, Cloud Storage URI, HTTPS URL | yes: the cards of the named general-purpose models list all four kinds and PDF; Live and other variants differ | audio 9.5 h per prompt; video 1 h (high resolution) to 3 h (low) at 1M context; PDF 1,000 pages. Inline limits disagree between guides (20 MB and 100 MB), so the effective inline limit is `unknown` | [file input methods](https://ai.google.dev/gemini-api/docs/file-input-methods), [audio](https://ai.google.dev/gemini-api/docs/audio), [video](https://ai.google.dev/gemini-api/docs/video-understanding), [documents](https://ai.google.dev/gemini-api/docs/document-processing), [model catalog](https://ai.google.dev/gemini-api/docs/models) |
| OpenRouter | per model, machine-readable: `architecture.input_modalities`; images and video by URL or base64 (video URL support varies by underlying provider), audio inline, PDFs by URL or base64 (parsed for any model, so a PDF's acceptance says nothing of the model's own input kinds) | yes, in its models API | none documented across models | [models API](https://openrouter.ai/docs/api/api-reference/models/get-models.md), [multimodal](https://openrouter.ai/docs/guides/overview/multimodal/overview.md) |

A limit is kept with the endpoint, tier and page it came from; where pages disagree, the limit is `unknown`.

## 2. What may leave

### The setting

One record, held where the person sees it before anything is sent (for the front door, the gateway's settings, shown with the key's cap in the console's settings form; for workers inside iii, the worker's settings. Showing it on the gateway's Models page is proposed, not built), with an entry per input kind and destination:

```
transfer: {
  <input kind>: {
    vendors:      "deny" | "ask" | "allow",   // default "deny" for image, audio, video, file
    allowed?:     [ "<provider>/<model>" … ], // exact ids; empty means none
    derived_text: "deny" | "ask" | "allow",   // what a transcript or description may do instead
  },
  own_server: { <input kind>: "deny" | "ask" | "allow" }, // only uploads from a device to the person's own server; no default here
}
```

- **Two destinations, never one for the other.** `own_server` answers only for the person's own server; any other destination, a vendor reached directly from a device included, is answered by the kind's vendor entry and `allowed`. An `own_server` allow never authorises an upload anywhere else.
- **Proposed defaults, the person's to set:** `deny` for every kind but `text`, and none for `own_server`. Text is governed by each worker as today and is not changed here.
- **`ask`** means one approval for one transfer: bound to the actual destination and that file, used once, and refused when it cannot be obtained. The approval gate as it stands does not give that: an earlier "always" grant can satisfy `always_ask` with no new press ([ladder.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/approval-gate/src/ladder.rs#L380-L385)); it keeps an excerpt of the call's arguments ([gate.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/approval-gate/src/functions/gate.rs#L299-L318)); and it fetches the calling session's title, description and metadata into the pending record it emits ([gate.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/approval-gate/src/functions/gate.rs#L361-L396), [events.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/approval-gate/src/events.rs#L99-L104)). So the approval runs without any standing grant, an earlier "always" answer never satisfying it, and with a content-free context, no session attached and arguments limited to the kind, size, duration, destination and a local reference the person's own page resolves, or through a separate approval that keeps no content. Where neither is available, `ask` refuses.
- **Exact ids.** `allowed` lists provider and model ids as the stack names them, the same spelling the gateway's caps use; no wildcards.

### Where it is checked

The check, and for `ask` its approval, runs before **every** outbound request that carries the media, of any kind, not only generation. A token count followed by a generation is two transfers; a retry to the same destination is another:

- a remote token count: `router::count_tokens` forwards messages, and `provider-anthropic` posts them to its counting endpoint ([count_tokens.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/llm-router/src/count_tokens.rs#L185-L193), [provider](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-anthropic/src/count_tokens.rs#L126-L168));
- a transcription, if the setting covers it (choice 5 below);
- a provider upload.

It runs against the destination the stack actually chose, with the setting as it reads at that moment (it can change while workers run):

1. **Before it leaves a device.** A device client that holds the media checks before every upload: against `own_server` for the person's own server, and against the kind's vendor entry and `allowed` for any other destination.
2. **Before it leaves the server.** Two steps, by two owners:
   - **Preflight:** `media::for-model` reads capability and setting and prepares, locally, either a file (`{bucket, key, content_type, bytes, seconds}`) or transcript segments with a `why`. It takes no question and makes no model call.
   - **Send:** the worker that makes the model call (Watching, the briefings) rechecks the current setting and the actual destination immediately before the transfer and owns any approval. A prepared file, a cached reference or a joined job is never authority to send.

   Then the router checks each actual attempt, as the stop that callers cannot skip, once it carries media parts. Until then the sender's check is the last one, and this contract says so. The router today retries the same provider on its own up to `retry_max` ([chat.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/llm-router/src/chat/chat.rs#L747-L751)); until each of its attempts is checked, a sender makes media-carrying calls with `retry_max: 0` and retries, after a fresh check, itself. Providers resend inside one attempt too: `provider-anthropic` after a fast-mode refusal ([upstream.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-anthropic/src/upstream.rs#L105-L141)) and `provider-openai-codex` after renewing its credential ([upstream.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-openai-codex/src/upstream.rs#L85-L125)). Each resend is another transfer: until a provider checks before it, those paths stay off for media-carrying requests.

3. **Again before each fallback.** A retry on another provider, another model or another proxy account is a new destination: the check runs again for it, in the layer that chooses it. Inside iii that is the router, which picks each attempt's provider. A fallback the checking layer cannot see is not allowed to carry media (below).

**Fail closed.** When the capability is `unknown`, the setting cannot be read, or the destination is not known, the media stays where it is. The caller may fall back to derived text where `derived_text` allows it, and says why (`capability`, `setting`, `limit` or `destination_unknown`).

- **The kind travels with it.** The original input kind and whether a thing is derived go with it to the sender, which checks that, not what it now looks like. Audio taken from a video is checked as `audio`, on its own.
- **A transcript can stay local.** When the vendor entry denies the media, a transcript may still be made locally, but it does not leave as ordinary text while `derived_text` denies it, cannot be read, or the destination is unknown.
- **A new destination is a new check,** for the media and for derived text alike.

### Fallbacks the checking layer cannot see: the front door

The front door relays to CLIProxyAPI, which picks the account, retries across accounts on errors and resolves its own model aliases inside one request. The door has no say in a single turn and sees no plan before it relays; afterwards it sees only the answer's `model` and usage and the proxy's trace id. So a check at the door judges the **requested** model, never where a retry lands, and "again before each fallback" cannot be met there. It belongs to whatever chooses each attempt: CLIProxyAPI itself for the personal door, and for a team the proposed team design on the same gateway path, whose responsibility it is (this gateway build serves personal traffic only and refuses team mode: [index.ts](https://github.com/JustYannicc/iii-workers/blob/43dd8b206360c4b8733669e2162ebd3a4632f4e5/workers/gateway/src/index.ts#L59-L62)). The layer that chooses each attempt rechecks before any fallback it permits.

What the door does instead, only for keys that declare a policy. A key without one, and its WebSockets, streams unchecked, so these rules guarantee nothing for traffic on such a key: media through the front door is covered only when every key that can reach it carries a policy, or when the sender is one that checks before sending.

- **A per-key list of input kinds** (`text`, `image`, `audio`, `video`, `file` for inline document bytes, `file_ref`) beside `models` and `endpoints` on the key's entry, as the daily caps already require those two. A key without the list keeps streaming untouched: buffering every body would change the door for everyone, and media bodies are large. A key with the list is refused WebSocket upgrades, as a capped key is (`403 cap_websocket_unsupported`): the door reads no socket frames, so it cannot check input kinds on a socket.
- **Read the body the way the proxy reads it, or refuse.** The same duplicate-name refusal and escaped-name handling the caps use. A reference the door cannot inspect (`file_id`, `file_url`, `image_url`, an Anthropic URL source, Gemini `fileData`) is `file_ref`, its own refusable kind, since the door cannot know what it points to; allowing `file_ref` never allows the kind behind it, so an unresolved reference fails closed. The duplicate-name check runs recursively over every content object that can carry media, not only the billing fields the caps check today. An unreadable body is a refusal, never a pass. The capped path's 8 MiB buffer and its 413 above it apply.
- **Refuse before any reservation or upstream request,** with one fixed code naming the kind, as `cap_not_allowed` does, spending nothing.
- **Derived text is not the door's to judge.** A transcript arrives as ordinary text, and the door cannot tell it from any other text; the `derived_text` entry is enforced by the sender, which knows what it made.
- **Proposed default: no media through the front door** until the layer that chooses each attempt checks it. The alternative, an operator listing a kind for a key and model on the statement that every account the proxy may route that model to is allowed it, is weaker: the door cannot check it, it cannot follow a changed setting, and it would settle the cross-vendor fallback choice below by assertion. It is offered only as the person's choice ([What only the person decides](#what-only-the-person-decides)).

### Traces

The router and each provider copy whole requests into trace spans by default: every Rust SDK worker records `iii.invocation.input` and `iii.invocation.output` unless `III_DISABLE_TRACE_PAYLOADS` is set, and the SDK's redaction covers secret-looking key names, not `data`, `messages` or `audio_base64`. Before any media is sent through them, the deployment sets `III_DISABLE_TRACE_PAYLOADS` on `llm-router` and on every provider worker that may receive it, the transcript fallback's path included, and that suppression (or a verified omission of content) is shown at every hop before the first send. `III_TRACE_PAYLOAD_MAX_BYTES` is not enough: a byte cap still keeps short payloads, a short transcript or prompt among them, which the no-content rule below forbids. A caller's own setting does not cover the workers it calls.

## 3. Usage, in its own units

| Unit | What counts | Reported by |
| --- | --- | --- |
| model tokens | input, cached input, output, reasoning, as the provider reports them | the router per turn; the front door per turn, which has no reasoning field today |
| media seconds | audio or video in a model's chat input, where the provider bills it by time | the layer whose record counts (below) |
| speech characters | characters billed for speech, as the speech provider reports them | the speech provider (`characters_billed`) |
| transcription seconds | audio sent to the transcription route, where billed by time | the transcription provider, as it reports what it billed |

- **One charge, one unit.** Each charge is counted in one unit, never two: a transcription charge is transcription seconds and never also media seconds; a speech charge is speech characters only. A turn can carry several charges, such as audio billed by time and text billed in tokens, and each is counted in its own unit.
- **Provider-reported only.** Missing means unknown, never zero. A refusal verified before dispatch has known zero usage. Estimates stay labelled as estimates: the router's `cost_usd` is the provider's figure when it gives one, else computed from catalog prices, possibly from only the rates it has, or absent ([pricing.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/llm-router/src/chat/pricing.rs#L7-L28)). `Usage` has no field saying which ([events.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/llm-router/src/types/events.rs#L120-L133)); a provenance field is proposed.
- **Retries the record cannot see.** The front door's record comes from the final answer, which cannot show what retries inside the proxy were charged: their usage is unknown until an authoritative per-attempt record exists. Nothing is converted between units or into money here; the gateway's own estimates stay labelled as estimates where they already are.
- **Counted once.** For callers inside iii the router counts the turn. For the front door's clients the count is the door's record, read from a copy of the answer the proxy returns (the proxy makes the vendor call, not the door). Everything else reads that count and never recounts it. A joined job or cached result never counts again. Each separately billed attempt counts once: a live transcription, its final tail and a charged retry are three. A fallback after a request was dispatched (a local dictionary or clean-up taking over) does not prove nothing was charged: that attempt's usage is what its provider reported, else unknown. Work done locally by the gateway is no proxy answer, so it is counted from the provider attempt's own evidence or marked unknown.
- **The router behind the front door.** iii's `llm-router` can use the front door as its providers' address. On that path the router's count is the one counted, and the door's `gateway::turn` record describes the same turn: a reader never adds the two. The two records share no reliable identifier, and the door's record keeps only six hex digits of the key's digest ([relay-headers.ts](https://github.com/JustYannicc/iii-workers/blob/43dd8b206360c4b8733669e2162ebd3a4632f4e5/workers/gateway/src/relay-headers.ts#L89-L94)), too few to tell keys apart reliably. So the router uses a client key of its own, the door marks that key's traffic at admission from the full verified key, and the record carries a content-free classification (`origin: "router"`) that totals leave out.
- **On the front door's record.** Media seconds, speech characters and other units go on `gateway::turn` as their own optional fields, read from the same copy of the answer as tokens, absent when not reported. The daily caps count requests, tokens and list-price USD only; a new unit feeds no cap unless a later change says so. On a WebSocket they ride the change that records one turn per upstream response.
- **For a team.** One authoritative count per provider attempt, each retry that reached the provider included; a redelivery reuses that attempt's receipt; only the terminal attempt counts toward request and error totals. One returned answer cannot establish usage for earlier attempts. Cache reads and writes are already inside the ledger's input count ([ledger README](https://github.com/JustYannicc/iii-workers/blob/43dd8b206360c4b8733669e2162ebd3a4632f4e5/workers/ledger/README.md#L46-L48), [contracts.ts](https://github.com/JustYannicc/iii-workers/blob/43dd8b206360c4b8733669e2162ebd3a4632f4e5/workers/ledger/src/contracts.ts#L49-L68)). The media and speech units proposed here are not in today's ledger contract, and nothing of a personal `gateway::turn` record (its key prefix, its conversation id) goes into team usage.
- **No content.** No text, audio, image, file name, title, key or voice id in usage records, events or traces.

## Who carries what

| Part | Carried by | Status |
| --- | --- | --- |
| Catalog fields, media parts, the stop before each attempt | `llm-router` and its providers, upstream | to be offered upstream after this is agreed |
| The front door's per-key input kinds and its refusal, for keys with a declared policy only | the gateway | proposed |
| Media and speech units on `gateway::turn` | the gateway | proposed; feeds no cap |
| A check before each fallback across accounts | whatever chooses each attempt: CLIProxyAPI for the personal door; for a team, the proposed team design on the same gateway path | not the personal door's; none today |
| Preflight: capability and setting read, a local file or transcript prepared, no model call | `media` (`media::for-model`), kept off the agent surface whatever `media::download` allows | designed by the media worker, reads this contract |
| Send: setting and destination rechecked right before transfer; the approval | the worker that makes the model call (Watching, the briefings) | reads this contract |
| `reader` | no change: text only | unchanged |
| Speech characters | the speech layer, as its own contract says | unchanged |
| Account Pools | builds none of it for personal use; in its proposed team design, team provider routing and accounting are its responsibility. Its metered Gemini example accepts only `gemini-api/gemini-3.6-flash`, excludes media on the wire, and forbids both retrying it and falling back to it ([GEMINI.md](https://github.com/JustYannicc/iii-workers/blob/43dd8b206360c4b8733669e2162ebd3a4632f4e5/examples/cliproxy/GEMINI.md#transport)) | unchanged |
| `iii-effect-adapters/language-model` | refuses non-image files today; reads the catalog fields when the router has them | follows the router |

## What changes upstream

1. `llm-router`: audio, video and file parts, a file part that carries bytes or names a stored object, and the catalog fields above.
2. Providers: mappings for each part, and filling `inputs` from the vendor's model listing where it has one.
3. Discovery decides by what a vendor publishes: a model is listed when its documented route support and its listed input and output modalities say the provider's route can serve it, where the vendor's model listing carries them. Where it does not, the conservative name filters stay: today they keep transcription, speech, realtime and image or video generation models out of a chat catalog, and an audio-input chat model is not caught by them, since no such word is in its id.
4. The declaration and its check against the serving provider, as for `tool_choice`, land with the first approved mapping of a kind, together with lifting that kind's refusal at the router, and are shown refusing a build whose declaration does not match what it serves.

## `unknown`, and what settles it

- **A model the vendor's pages do not name** (an alias, a dated snapshot, a proxy's rewritten id): `unknown` until a model card or the vendor's own model listing names it.
- **That a vendor accepts what it documents, through a given provider:** source shows what a provider sends and refuses; acceptance is shown only by a test with synthetic media on a scratch setup, never by sending a person's media.
- **How media travels:** for every kind, inline bytes, a vendor file id, an external URL and a tool-mediated read are four different things, each `unknown` until shown. A text note about an attachment proves none of them.
- **Billed media time and speech characters:** today's routes report tokens and `cost_usd` only; `router::transcribe` returns a `duration_secs` that `provider-elevenlabs` and `provider-sarvam` take from the largest word or segment end they have, possibly absent ([elevenlabs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-elevenlabs/src/speech.rs#L467-L473), [sarvam](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/provider-sarvam/src/speech.rs#L351-L357)), and the router forwards ([speech.rs](https://github.com/iii-hq/workers/blob/a13a9d247d724a2a89f9abbb64402e6a47569704/llm-router/src/speech.rs#L360)). It can be shorter than the recording; neither it nor samples over rate is billed time. Settled only by a provider reporting what it billed.
- **What traces keep:** the SDK copies inputs and outputs into spans by default, and `III_TRACE_PAYLOAD_MAX_BYTES` left unset or `0` means no cap; what a deployment actually retains is shown only by its own configuration and stored traces.

## What is recorded, and what never is

- **Recorded:** the provider, model, input kind, size and duration of what was sent, the decision (`sent`, `asked`, `refused`, `derived_text`) and its reason, and the usage units above.
- **Never:** the media, a transcript, a title or file name, the question asked, a key, an account's identity.

## What only the person decides

1. The defaults of the setting, and whether `ask` is the default for any kind instead of `deny`.
2. Whether derived text (a transcript) leaving follows its own entry, as proposed, or the media's.
3. Which providers and models go in `allowed` for each kind.
4. Whether a fallback may move media to another vendor at all, or only to another account of the same vendor.
5. Whether the setting covers audio sent to the transcription route, and with what default. Dictation processes locally by default and can send audio when configured with a remote backend.
6. The `own_server` entry's default: whether a device's upload to the person's own server needs no check, asks, or follows the vendor entry.
7. Whether the front door may carry media on an operator's statement about the proxy's accounts (above), before the layer choosing each attempt can check it.
