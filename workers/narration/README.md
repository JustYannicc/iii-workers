# narration

Turns a script into audio files: one clip per line, all in one voice, each kept in iii's storage worker with its length and, where the provider gives them, the time of every word. Made for video, where pictures are cut to the voice-over, and for anything else that needs files with exact timings. Speech goes through iii's model router (`router::speak`); the voice comes from a preset of iii's `voice` worker, or is named directly.

## Install

```sh
iii call compose::add worker=narration
```

It needs iii's `llm-router`, 1.7.4 or later, with a speech provider behind it, iii's `storage` with a bucket named `narration` (a setting), and iii's `state`. The bucket is checked by writing an empty `<job>/.ready` to it and deleting it before each new batch, which storage reports to anything observing its events. For an S3 bucket, give storage's credentials list rights (`s3:ListBucket`) too: without them S3 answers a removed file with 403 instead of 404, and a batch whose kept file was removed is refused as `unavailable` instead of rendered again. Presets need a `voice` worker that has them (`voice::presets::get`); without one, give `voice` and `model`.

## Quickstart

```sh
iii call narration::batch --json '{
  "preset": "english",
  "clips": [
    { "id": "intro", "text": "Here is the first line." },
    { "id": "outro", "text": "And that is all." }
  ]
}'
# { "status": "done", "job": "n3f…", "preset": "english", "fell_back": false, "cached": false,
#   "clips": [ { "id": "intro", "object": { "bucket": "narration", "key": "n3f…/1a4a43cb-0/intro.mp3" },
#                "mime": "audio/mpeg", "duration_secs": 1.512, "words": [ { "text": "Here", "start": 0.05, "end": 0.21 }, … ],
#                "provider": "edge", "model": "edge", "voice": "en-US-AndrewNeural", "cached": false }, … ],
#   "attempts": [ { "model": "edge", "provider": "edge", "rendered": 2, "failed": [] } ] }
```

A batch that takes longer than `wait_seconds` answers `{ "status": "working", "job", "done", "total" }`. Call again with `{ "job": "…" }`, or the same input, to join it: nothing is rendered twice. `narration::on-job` says when it ends.

Set `limit` for a page of clips and pass `next_offset` as `offset` with only the `job` and page options to continue. Use `include_words: false` to hide word times (`words_omitted`) without changing the render or billing. Changing `words` with `clips` requests a different job. Check `used_default_language` before using a voice when the requested language had no matching preset.

## Configuration

Entry `default-narration` in the default Compose namespace (`narration` when started directly); the next call uses a change, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `bucket` | `narration` | The storage bucket clips go into, as `<job>/<render>-<voice>/<clip>.<ext>`. It must exist. The same clips after a change are a new batch, rendered and billed again. |
| `concurrency` | `4` | Clips of one batch rendered at once (each batch has its own). Lower it when a provider rate-limits. |
| `maxClips` | `500` | The most clips one batch may have. |
| `speakTimeoutSeconds` | `150` | How long one clip may take at the router before it counts as failed (and billed, for all anyone knows). |
| `timeoutMinutes` | `30` | The longest a batch may take, every voice of the chain included. |
| `waitSeconds` | `20` | How long a call waits before answering `working`, when the caller does not say. Keep it under the callers' call timeout (30 seconds by default in iii). |

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `narration::batch` | Renders clips into storage in one voice, or joins a batch by its job | `NarrationRefused` |

Input: `clips: [{id, text}]` (or `job` to join), and one of `preset`, `voice` (with `model`) or `language` (whose preset the voice worker's settings name, matched as the voice worker matches it: the same tag in any case, else the same primary language, else its `default_language`); `format` (`mp3`, `wav` or `opus`, `mp3` by default; raw `pcm16` is not offered, since providers answer it without the sample rate its length needs: ask for `wav`), `words` (true by default), `fresh` (render again, billed again) and `wait_seconds`.

`narration::batch` refuses a call with a field it does not take, in a clip too, names the field and renders nothing. What a caller may rely on:

- **One clip per input line, in input order.** A clip's file is `<bucket>/<job>/<render>-<voice>/<id>.<ext>`: each render, and each voice it tries, writes under a folder of its own, so no two attempts share a file. The job is the same for the same clips, voice, language, format and words.
- **`duration_secs` is the router's**: the provider's own figure when it gives one, else what the router reads from the audio, less the silence an MP3 or Opus encoder adds where the file records it. A provider's own figure is taken as it is, also when it is only the end of the last word. A clip the router answers without a length, or with a length of 0, fails as `unmeasurable`; before 1.7.4 the router does that for every provider that gives no figure. Nothing is trimmed, padded or levelled.
- **`words` are exactly the words of the clip's text** split on whitespace, audio tags (`[…]`, dropped without a trace as the router drops them, so `Really?[laughs]Yes` is one word) and tokens with no letter or digit (a spaced dash, a lone `...`) left out, same count, in the text's own spelling, with seconds from the clip's start. They come from the provider as it gave them; when it gives none, not exactly those words one for one (compared by their letters and digits, in any case), or times that run backwards or past the end of the audio, the clip has no `words` and `words_note` says why. They are never guessed or trimmed.
- **A batch never mixes voices.** When a clip fails, clips not yet started are not started; then the whole batch moves to the preset's next voice (fallback `chain`) or fails (fallback `fail`, and always for a voice named directly). Entries a device renders (`where: device`) are skipped, as the voice worker skips them. `fell_back` is true when a voice was tried and failed before the one that rendered the batch. A failed batch answers `status: "failed"`, naming each failing clip with a `reason`: `quota`, `key`, `provider_down`, `bad_text`, `unmeasurable`, `too_large`, `storage`, `timeout` or `failed`. Files of a voice that was left are deleted. A clip that failed because storage did (`storage`) ends the chain there: another voice cannot mend it.
- **A preset's tag** (`tags: {tag, placement}`) goes before each clause or each sentence exactly as the voice worker places it (end punctuation, for clauses also `,` `;` `:` `—` `、` `，`, with any closing quote or bracket, then white space; or a line break), once where the text already has it, and only for the preset's first voice: a fallback voice reads the text without it. It is never a word. Each chain entry's `settings` are passed to the router as `settings`, as the voice worker passes them; a router that does not take provider settings leaves them out.
- **What was billed is told once.** `characters_billed` is the provider's own figure, absent when it gave none (unknown, not zero). `attempts` lists every voice tried with the clips it rendered, each a billable call whether its file was kept or not, a batch cut short by its time limit or a stopping worker included. The first answer of a batch says `cached: false`; every later answer of the same render (a joined or repeated call, one after a restart, a failure told again) says `cached: true` and leaves `characters_billed` out of its clips and attempts. Which telling is first is claimed in iii's state worker with compare-and-set, so two callers at once, in any process, never both get it; while iii's state worker does not answer, or takes no writes, an answer goes out without its billed figures rather than risk telling them twice; the batch's own wide event still carries them. A batch cut short counts each call it had sent and not heard back from as rendered, by an unknown amount, and so does a call that timed out or was cut off at the router after it was sent.
- **An ended batch is kept** in iii's state worker (scope `narration`): its last done answer while its files are in storage (one whose file was removed renders again), and its last failure. A failure nobody heard yet is told to the next call, with only the job or the same clips, after a restart too; a call with only the job hears the newest answer. A render that ends done replaces the kept answer and deletes the files it named; one that fails, `fresh` included, leaves the earlier answer and its files as they were. `fresh: true` renders again even while the last batch is in memory, unless what is kept or in memory was never told: then that is told first, since its render was billed. A batch that fails or is cut short deletes every file it stored. All of this holds for one narration process at a time, which is how an engine runs a worker (one per name), restarts included; should two processes render the same job at the very same moment, a render replaced before anyone heard it reports what it billed on its own wide event only.

`NarrationRefused` comes before anything is rendered, with a `reason`: `bad_input` (no clips, a repeated id, a clip with no words, too many clips, both a preset and a voice, a model without a voice, a blank preset, voice, model or language, a `job` that is not the one the clips name), `no_voice` (no preset, voice or language with a preset), `presets_unavailable` (the voice worker has no presets: give `voice` and `model`), `unknown_preset`, `unknown_job`, `unavailable` (iii's state or storage worker, or the voice worker, did not answer, or the bucket takes no files: nothing is rendered when whether it was rendered before, or where its files would go, cannot be told).

## Events

| Event | Reports |
| --- | --- |
| `narration::on-job` | A batch started (`working`) or ended (`done`, `failed`): `job`, `render` (new for each render of the job), `clips` (how many), `preset`, `fell_back`, and the ids of `failed` clips |

Each is raised once per render's start and end (dedupe on `job` and `render`), a render stopped by its worker included, to whatever observes it at that moment; an observer that was away does not get it again. It carries no text and no voice: call `narration::batch` with the job for the clips.

## Permissions

`narration::batch` writes into the person's own bucket and reaches nobody else; a paid voice is the deployment's cost through the router, as model tokens are, so it is allowed without approval. A deployment that wants a person to see each paid batch first puts it in approval-gate's `always_ask`. `narration::on-config-change` is denied to agents. The event is private: only the worker raises it, and a chat may observe it.

## Observability

Each call is one wide event: the job, the number of clips, the preset, and whether it joined. Each batch is one more event of its own (`narration.job`): its clips, characters, seconds, and per voice tried the model, the provider, clips rendered and failed, and characters billed. Never the text, the audio or a voice's name. Function payloads are kept out of the engine's traces (`iii-effect/private`), but each clip's text goes to iii's model router, and `llm-router` keeps what it sends to a provider, the text included, in the engine's traces, whatever this worker's setting.
