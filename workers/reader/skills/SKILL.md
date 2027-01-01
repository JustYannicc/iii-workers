---
name: reader
description: >-
  Turns one link into readable text, whatever it points at (a web page, a PDF or office file, a video or audio page's captions or transcript, a post on X), when a person hands over a link and wants to know what it says: read it with web::fetch, format markdown and offset 0, and call reader::read only as When to Use says; for a video's file or timed segments, use media.
---

# reader

The reader takes a link and returns what it says as Markdown, so the caller does not have to know what kind of thing the link is. It decides from the link and from what the site answers: a page is fetched and reduced to its article, and opened in a browser when a plain request does not give the article; a PDF or office file is converted; a video or audio page gives its captions, or, when it has none, a transcript made from the audio by a local speech model; a post on X comes with its thread.

An hour of audio can take minutes. If you can observe, observe `reader::on-read-finished` before asking, then call again when the matching event arrives. Otherwise call again with the same link until the text or a failure comes back. Each call joins the same read.

It leans on other workers of the same engine: `web` for every request, `browser` for pages that need rendering, `pdf` and `document` for files, and `media` (`media::transcript`) for video and audio. A kind whose worker is missing fails with reason `unavailable`; `reader::status` says what is missing.

## When to Use

- You have a link and need to know what it says, whatever kind of thing it is: `web::fetch` with the link exactly as given, `format: "markdown"` and `offset: 0`. Where `web`'s `page_reader` setting names this worker, it asks the reader first, and an answer marked `page_reader: true` is the reader's.
- An answer marked `page_reader: true` is the reader's: `reader` says what it read, and `reader.complete`, `reader.paywalled` and `reader.warnings` how far to trust it.
- An unmarked answer with `reader_error` is `web`'s own fetch after the reader could not read the link, and `reader_error.error` says why (`refused`: a sign-in page, a bot check or the site's refusal; `not_found`, `no_text`, `too_large`, `blocked_address`, `timed_out`; `unavailable`: see `reader::status`; `failed`: the site's own error or something else that went wrong, or `web`'s word for a reader that failed or answered unusably; `timeout`: the reader ran late, so ask again). Use `web`'s text when it holds what was asked; otherwise say why and give the person the link. A failure is remembered (10 minutes for `refused`, `not_found`, `no_text`, `too_large`, `blocked_address`; a minute for `timed_out`, `failed`, `unavailable`): `fresh: true` tries it again once it is `retryFailedSeconds` old (30 seconds by default). `reader_error.message` is a fixed sentence for its reason; the code is what to branch on.
- An unmarked answer without `reader_error`, for a link that is not a plain article (a video or audio page, a PDF or office file, a post on X, a `content_type` other than HTML), a thin text, a text cut with no `next_offset`, or a refusal: the reader did not read it (it was not asked: a call other than the above, too short a `timeout_ms`, a reader not running, a `web` without a page reader or these fields; or it passed, as a reader allowed private addresses passes everything). Call `reader::read` with the link; if agents are denied it, ask `web::fetch` again as above with `timeout_ms` left to `web`'s default, and see `reader::status` for whether the reader runs.
- A person pasted a video or podcast link and wants to know what is said in it, or where: read it as above; a transcript gives the time of each paragraph (`reader::read` with `timestamps: true`).
- A document is behind a link, not on disk: read it as above; `pdf` and `document` are for files you already hold.
- `web::fetch` says it is still reading (`error: "timeout"`) or `reader::read` answers `status: "working"`. Match the id as below if already observing. Otherwise repeat the same call without `fresh`, keeping the link, format and offset. Keep `timeout_ms` or `wait_seconds` within your call timeout. A `web::fetch` timeout without a read id needs another call, with a larger `timeout_ms` if requested.
- The answer has a `next_offset`: the text is longer than one answer. Call again with that `offset`; stop when `next_offset` is null. `web::fetch` gives `next_offset` only when the call had an `offset`. A `page_reader: true` that comes or goes between windows means read again from offset 0; if it keeps changing, read from 0 with the header `cache-control: no-cache`, which `web` reads alone, unmarked.
- A link may read differently now (the page changed, a failure may have passed), and what changes by the day needs it: a page is kept for a day by default, and the line `Read … UTC` above the text (`read_at` from `reader::read`) says when it was read. Then `fresh: true` on the first window, with `web::fetch` or `reader::read`. A read that finished in the last minute counts as fresh, and a failure is tried again only once it is `retryFailedSeconds` old (30 seconds by default); never pass it while polling a read that is still running.
- You want to know what the reader can read here before relying on it, or a read failed with reason `unavailable`: `reader::status`.

## Boundaries

- It reads one link. It does not search the web, crawl a site, or follow the links in what it read.
- It does not log in, solve captchas or get around paywalls. A site that refuses fails with reason `refused`; a paywalled article comes back with `paywalled: true` and only the part the site showed.
- It recognises no text in pictures: a scanned PDF fails with reason `no_text`, and the pictures in a post are described only when their author described them.
- Read `warnings` and `complete` (through `web::fetch`, under `reader`) before trusting the text. A transcript made by a speech model or from automatic captions gets names and rare words wrong; a page may not be whole.
- `text` is the content alone. The title, the source and the date are separate fields.
- `reader`, `reader_error` and `fresh` come through a `web` whose page-reader protocol carries them; an older `web` drops them, and its unmarked answer says nothing of why.
- Links to the reader's own host, private networks and tailnet addresses are refused with reason `blocked_address`.
- A failure is remembered for a short while and answered again without a new attempt; `fresh: true` tries again once it is `retryFailedSeconds` old (30 seconds by default), however often it is asked.
- A profile, a search or a list on X is not a post and is read as an ordinary page, which X usually refuses.
- For anything interactive (clicking, forms, screenshots) use the `browser` worker directly.
- For a video's file, its timed segments or its caption tracks, use the `media` worker (`media::download`, `media::transcript`, `media::captions`); the reader gives the words as text only.
- A call with a field `reader::read` does not take is refused ("it takes no field …") and nothing is read: correct the name and call again.

## Functions

- `reader::read` — read a link when `web::fetch` did not (When to Use says when); return its text, title, source and kind, or what the reader is doing when it takes longer than the caller waits; the same call reads on in a long text.
- `reader::web::fetch` — internal: `web::fetch` asks it first when `web`'s `page_reader` names this worker; call `web::fetch`, not this.
- `reader::status` — say which kinds of link the reader can read on this engine right now, and what is missing for those it cannot.
- `reader::on-read-finished` — observe this private event for the outcome of a read that answered working.
- `reader::on-config-change` — re-reads the worker's settings when the configuration worker reports a change; the configuration worker's event runs it, nothing else should.

## Observing events

For a long read, observe first, then ask once, then rely on the event. Nothing is replayed. Skip this for a read you can wait for in one call. An immediate result needs no event.

Register a target and observe the private event without args. This example uses an `id` from a working answer.

```ts
iii.registerFunction("consumer::finished", handleRead);
iii.observe(
  {
    function_id: "reader::on-read-finished",
    capture: ["input"],
    filters: { "input.id": { $eq: id } },
  },
  "consumer::finished"
);
```

Wait for the observer to be active, then ask once in case the read already ended. When starting a new read, omit the filter and keep events that arrive before the reply. Match `input.id` against the random id in the `web::fetch` timeout message or the `reader::read` working answer. All callers of one read share it.

Ignore duplicate `event_id` values. On `done` or `failed`, call again promptly without `fresh` for the result. Some failures are remembered for only a minute. If the worker stops mid-read, no event comes. Then read once more. See `get function info` on `reader::on-read-finished` for the fields.
