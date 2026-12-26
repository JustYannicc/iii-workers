---
name: media
description: >-
  Gets video and audio from a link on YouTube or another site yt-dlp knows: what it is, its captions, its speech put into words by a local Whisper model, or the file itself into iii's storage worker; also puts a stored audio or video file into words. Use it for the file, its details or timed segments; for a link a person just wants to read, reader is simpler and calls media itself.
---

# media

The media worker is for work on video and audio as such: knowing what a video is, getting its timed captions, getting what is said in it when it has no captions, or getting the file to keep, cut or play. It runs yt-dlp, ffmpeg and whisper.cpp in a Podman container with no network on its own host, one per job, beside the job's own link guard when the job opens a link, and puts downloads into a bucket of iii's `storage` worker, from where any caller gets them with a signed link or in ranges. To turn any link into readable text without caring whether it is a video, use `web::fetch` with `format: "markdown"` and `offset: 0` (the reader's skill says when `reader::read` reads it instead); the reader calls this worker for video and audio.

Jobs differ in length by orders of magnitude: the details of a video take seconds, an hour of audio without captions takes minutes. Each function answers `status: "done"` with its result, or `status: "working"` with its stage after `wait_seconds`; the job keeps running, and calling again with the same input joins it. Results are kept, so asking again costs nothing. A job's stages and its end are also raised as `media::on-job`.

It needs the container program and the worker's image on its host, and iii's `storage` worker with the bucket named in its `bucket` setting for downloads and stored files. A function whose part is missing fails with reason `unavailable`; `media::status` says what is missing.

## When to Use

- You need the words of a video or audio with their times, to cite, cut or summarise: `media::transcript`, which takes the captions where there are any and the audio otherwise.
- You only want captions a person or the site made, never a speech model's guess: `media::captions`.
- You need the title, author, length or caption languages of a video before deciding what to do with it: `media::details`.
- You need the video or its audio as a file, to play, cut or keep: `media::download`, then `storage::presignUrl` with method GET for a link a player can seek in.
- You hold a recording in iii's `storage` worker (a meeting, a voice memo longer than a few minutes) and want its words: `media::transcript` with `file`.
- A call answered `status: "working"`: call it again with the same input until it says `done`.
- A call failed with reason `unavailable`: `media::status`.

## Boundaries

- To read a link as text, whatever it is, use `web::fetch` with `format: "markdown"` and `offset: 0` (the reader's skill says when `reader::read` reads it instead); the reader calls this worker for video and audio and returns Markdown.
- Live dictation and short clips you hold in memory belong to the `voice` worker (`voice::transcribe`, `voice::dictation::*`); this worker is for recordings of minutes to hours, from links or storage.
- It does not log in or pass cookies. A video behind a sign-in, an age check or a bot check fails with reason `refused`; sites often refuse servers' addresses.
- Playlists, channels and live streams are not jobs: a link to one is taken as its first video, or fails while the stream is live.
- Transcripts from a speech model or from automatic captions get names and rare words wrong; `source` and `warnings` say which it is.
- Downloads are deleted from storage after the `keepFileHours` setting. Copy what you want to keep.
- Links to the worker's own host, private networks and tailnet addresses fail with reason `blocked_address`.
- A failure is remembered for a short while; `fresh: true` tries again. Do not pass `fresh` while polling a job that is `working`.
- A call with a field its function does not take is refused ("it takes no field …") and no job starts: correct the name and call again.

## Functions

- `media::details` — what a video or audio link is: title, author, length, kind, live or not, and its caption languages.
- `media::captions` — the captions a video's site has, as timed segments; never a transcript of its audio.
- `media::transcript` — what is said in a video or audio, from a link or a stored file, as timed segments: captions where the site has them, the audio put into words otherwise.
- `media::download` — the video, or its audio alone, from a link into iii's storage worker.
- `media::status` — what the worker can do on this engine right now, and what is missing for what it cannot.
- `media::on-job` — the event raised at each stage of a job and at its end; observe it, never call it.
- `media::on-config-change` — re-reads the worker's settings when the configuration worker reports a change; the configuration worker's event runs it, nothing else should.

## Observing events

`media::on-job` is raised each time a job starts a stage (`status: "working"`) and once when it ends (`done` or `failed`, with a `reason`). Observe it when you start long jobs, such as an hour of audio or a large download, and would rather be told than poll: a video app showing progress, or a workflow that waits for a transcript. Once it says `done`, call the function that started the job again with the same input: the result comes back at once. Do not observe it for short jobs whose answer you already wait for.

Register a target function, then observe `media::on-job` with a filter on `input.id`, which every `working` answer carries, or on `input.function` and `input.subject` (the link, or `bucket/key`). The target receives the observation, with the event as its `input`; the event's fields are in `get function info` for `media::on-job`.

```ts
worker.registerFunction("myapp::on-media-job", async ({ input }) => {
  if (input.status !== "working") await refresh(input.subject);
  return null;
});
worker.observe(
  {
    function_id: "media::on-job",
    filters: { "input.function": { $eq: "media::download" } },
  },
  "myapp::on-media-job"
);
```
