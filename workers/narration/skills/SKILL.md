---
name: narration
description: >-
  Renders script lines as audio files with exact durations and word timings, one clip per line in one voice, into iii's storage. Reach for it to make a voice-over for a video or any batch of speech files that must line up with pictures; for reading text aloud once, use voice::speak.
---

# narration

Takes a list of lines (`clips: [{id, text}]`) and a voice (a preset of iii's voice worker, a voice and model, or a language), and renders every line through iii's model router into a file in iii's storage worker. Each clip comes back with its file, its length as the router gives it (the provider's figure, else read from the audio), and the time of each word when the provider gives them. A batch is always one voice: if any line fails, the whole batch moves to the preset's next voice or fails, as the preset says.

## When to Use

- A voice-over for a video: one clip per script line, cut to its `duration_secs` and timed by `words`.
- Any set of speech files that must be in one voice and have known lengths.
- Following a long batch: call again with its `job`, or observe `narration::on-job`.

Set `limit` for a page of clips and pass `next_offset` as `offset` with only the `job` and page options to continue. Use `include_words: false` to hide word times (`words_omitted`) without changing the render or billing. Changing `words` with `clips` requests a different job. Check `used_default_language` before using a voice when the requested language had no matching preset.

## Boundaries

- It does not play audio or read text aloud on a device; that is `voice::speak` and the devices' `audio::play`.
- It does not trim, pad or level audio, and never guesses word times: a clip whose provider gave none, or not exactly the clip's words, has no `words` and says why in `words_note`.
- Paid voices cost the deployment; a repeated or joined batch says `cached: true` and costs nothing again. `fresh: true` renders and bills again.
- Presets need a voice worker that has them; without one it fails with `presets_unavailable`: give `voice` and `model`.
- A call with a field `narration::batch` does not take is refused ("it takes no field …") and nothing is rendered: correct the name and call again.

## Functions

- `narration::batch` — render `clips` with `preset`, `voice` (+ `model`) or `language`, or join a batch by `job`. Answers `done` with each clip in input order, `working` after `wait_seconds` (call again), or `failed` naming each failing clip and its `reason` (`quota`, `key`, `provider_down`, `bad_text`, …). Fails with `NarrationRefused` for bad input or an unknown preset or job.
- `narration::on-job` — the batch event: observe it, never call it (only narration does).

## Observing events

`narration::on-job` is raised when a batch starts (`status: "working"`) and once when it ends (`done` or `failed`), with `job`, `clips`, `preset`, `fell_back` and the ids of `failed` clips. Call `narration::batch` with the job to get the clips.

```ts
worker.registerFunction("video::on-narration", async ({ input }) => {
  if (input.status === "done") {
    await worker.call({
      function_id: "narration::batch",
      payload: { job: input.job },
    });
  }
  return null;
});
worker.observe(
  { function_id: "narration::on-job", capture: ["input"] },
  "video::on-narration"
);
```
