---
name: reader
description: >-
  Turns one link into readable text, whatever it points at (a web page, a PDF or office file, a video or audio page's captions or transcript, a post on X), when a person hands over a link and wants to know what it says: read it with web::fetch, format markdown and offset 0, and call reader::read only as When to Use says; for a video's file or timed segments, use media.
---

# reader

The reader takes a link and returns what it says as Markdown, so the caller does not have to know what kind of thing the link is. It decides from the link and from what the site answers: a page is fetched and reduced to its article, and opened in a browser when a plain request does not give the article; a PDF or office file is converted; a video or audio page gives its captions, or, when it has none, a transcript made from the audio by a local speech model; a post on X comes with its thread.

Reads differ in length by orders of magnitude. A page takes a second, a page that needs a browser five, a video with captions ten, and an hour of audio without captions several minutes. A read therefore answers in one of two ways: the text, or that it is still reading (`reader::read`'s `status: "working"` with a guess at how long is left; through `web::fetch`, `error: "timeout"` with a message saying to call again). A read keeps running after the call that started it returns, and calling again with the same link picks that same read up; nothing is started twice. Finished reads are kept, so reading the same link again, or reading on in a long text, costs nothing.

It leans on other workers of the same engine: `web` for every request, `browser` for pages that need rendering, `pdf` and `document` for files, and `media` (`media::transcript`) for video and audio. A kind whose worker is missing fails with reason `unavailable`; `reader::status` says what is missing.

## When to Use

- You have a link and need to know what it says, whatever kind of thing it is: `web::fetch` with the link exactly as given, `format: "markdown"` and `offset: 0`. Where `web`'s `page_reader` setting names this worker, it asks the reader first, and an answer marked `page_reader: true` is the reader's.
- An answer with text is not marked `page_reader: true`, and the link is not a plain article (a video or audio page, a PDF or office file, a post on X, a `content_type` other than HTML), its text is thin, it was cut (`bytes_truncated: true` with no `next_offset`), or the site refused it (a sign-in, bot check or consent page, an HTTP 401, 403 or 429): `reader::read` with the link, which pages a long text and, where `web` has no page reader, may get past a refusal in a browser. Where `web` has no page reader it reads what `web::fetch` cannot; where it has one, the reader did not read the link (it could not, was not running, or was not asked) and `reader::read` reads it or says why, unless agents are denied it, when `reader::status` says what is missing.
- A person pasted a video or podcast link and wants to know what is said in it, or where: read it as above; a transcript gives the time of each paragraph (`reader::read` with `timestamps: true`).
- A document is behind a link, not on disk: read it as above; `pdf` and `document` are for files you already hold.
- `web::fetch` answered `error: "timeout"` with a message saying to call again, or `reader::read` said `status: "working"`: the read is still running. Call again with the same link (and `format` and `offset`), with a `timeout_ms` (`web::fetch`: a short one leaves the reader less time, and under about 5 s it may not be asked) or `wait_seconds` (`reader::read`) that fits your own call timeout, until the text comes. A `web::fetch` timeout that says to raise `timeout_ms` is the site being slow: raise it.
- The answer has a `next_offset`: the text is longer than one answer. Call again with that `offset`; stop when `next_offset` is null. `web::fetch` gives `next_offset` only when the call had an `offset`. A `page_reader: true` that comes or goes between windows means read again from offset 0; if it keeps changing, read from 0 with the header `cache-control: no-cache`, which `web` reads alone, unmarked.
- `reader::read` is refused to you (agents are denied it here): where `web`'s `page_reader` names this worker, a `web::fetch` called as above (the link, `format: "markdown"`, `offset: 0`, nothing else, `timeout_ms` left to `web`'s default) has asked the reader, so its unmarked answer that is cut, refused or thin is final. After any other call, ask again that way; if it is still unmarked, say what came back (a sign-in, a refusal, a short page), give the person the link, and see `reader::status` for whether the reader runs.
- You want to know what the reader can read here before relying on it, or a read failed with reason `unavailable`: `reader::status`.

## Boundaries

- It reads one link. It does not search the web, crawl a site, or follow the links in what it read.
- It does not log in, solve captchas or get around paywalls. A site that refuses fails with reason `refused`; a paywalled article comes back with `paywalled: true` and only the part the site showed.
- It recognises no text in pictures: a scanned PDF fails with reason `no_text`, and the pictures in a post are described only when their author described them.
- Read `warnings` and `complete` (through `web::fetch`, the quoted lines under the heading) before trusting the text. A transcript made by a speech model or from automatic captions gets names and rare words wrong; a page may not be whole.
- `text` is the content alone. The title, the source and the date are separate fields.
- Through `web::fetch`, kind, paywall and warnings come as lines under the heading, not fields; a failed read comes back as `web`'s plain answer without the reason; `fresh` cannot be asked for (`cache-control: no-cache` reads with `web` alone). `web` passes on only its own fields.
- Links to the reader's own host, private networks and tailnet addresses are refused with reason `blocked_address`.
- A failure is remembered for a short while and answered again without a new attempt; `reader::read` with `fresh: true` tries again. Do not pass `fresh` while polling a read that is `working`.
- A profile, a search or a list on X is not a post and is read as an ordinary page, which X usually refuses.
- For anything interactive (clicking, forms, screenshots) use the `browser` worker directly.
- For a video's file, its timed segments or its caption tracks, use the `media` worker (`media::download`, `media::transcript`, `media::captions`); the reader gives the words as text only.

## Functions

- `reader::read` — read a link when `web::fetch` did not (When to Use says when); return its text, title, source and kind, or what the reader is doing when it takes longer than the caller waits; the same call reads on in a long text.
- `reader::web::fetch` — internal: `web::fetch` asks it first when `web`'s `page_reader` names this worker; call `web::fetch`, not this.
- `reader::status` — say which kinds of link the reader can read on this engine right now, and what is missing for those it cannot.
- `reader::on-config-change` — re-reads the worker's settings when the configuration worker reports a change; the configuration worker's event runs it, nothing else should.
