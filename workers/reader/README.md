# reader

Give it a link, get back what the link says: readable Markdown with its title, its source and what kind of thing it was, whether the link is an article, a PDF, a video or a post.

**With a released `web` worker,** `web::fetch` reads HTML pages only, and `reader::read` is how an agent or a worker reads any other link. **With a `web` that has the `page_reader` setting** (in iii's `web` worker on the [`web/page-reader`](https://github.com/JustYannicc/workers/tree/web/page-reader/web) branch; no release has it) set to `reader`, `web::fetch` in page-reading mode reads the same links through the reader's `reader::web::fetch`, and a caller needs to know nothing of the reader ([Behind web::fetch](#behind-webfetch)). On such an engine `web::fetch` is the way to read a link, and `reader::read` is for an answer with text that was not the reader's (not marked `page_reader: true`). A caller cannot see `web`'s settings, so it reads with `web::fetch` first either way and goes by the mark, as [the skill](skills/SKILL.md) says.

## Install

```sh
iii call compose::add worker=reader worker=media
```

`media` reads video and audio; without it, pages, files and posts still read. It needs an image built on its host first, and its container held to the internet (`MEDIA_CONTAINER_ARGS`), without which a reader that refuses private addresses (its default) reads no video or audio: see [its README](https://github.com/JustYannicc/iii-workers/tree/main/workers/media#what-it-needs). The stock workers the reader calls (`web`, `browser`, `pdf`, `document`) are added as [What it needs](#what-it-needs) shows.

## Quickstart

```sh
iii call reader::read link=https://en.wikipedia.org/wiki/Podman
# { "status": "done", "kind": "page", "title": "…", "url": "https://en.wikipedia.org/wiki/Podman", "text": "…", "total_chars": …, "next_offset": null, "warnings": [], "steps": [ … ], … }

iii call reader::read link=https://www.youtube.com/watch?v=jNQXAC9IVRw timestamps=true
# { "status": "done", "kind": "video", "text": "[0:00] …", "warnings": [ … ], … }

iii call reader::status
# { "abilities": [ { "reads": "…", "ready": true, "note": "…" }, … ] }
```

A read that takes longer than `wait_seconds` answers `{ "status": "working", "id": "…", "stage": "…", … }`. [Observe its finish](#events) or [call again](#long-reads) with the same link.

## Configuration

Every setting can be changed while the worker runs, with `configuration::set` on the entry `reader` (the container's name under Compose, such as `default-reader`).

| Setting | Default | For |
| --- | --- | --- |
| `waitSeconds` | 20 | How long `reader::read` waits before answering `working`, when it does not say. Keep it under the callers' call timeout (30 seconds by default in iii) |
| `maxChars` | 60000 | Characters one answer returns when a call does not say; the rest follows through `next_offset` |
| `keepPageHours`, `keepMediaHours`, `keepPostHours` | 24, 8760, 1 | How long a read is kept, by kind; 0 keeps nothing. The media worker keeps its transcripts too, by its own `keepTextHours` |
| `keepMostMb` | 1024 | The most the kept reads may take on disk; past it the oldest go first, whenever a read is kept and in the hourly sweep |
| `useBrowser` | true | Open pages a plain request cannot read in the browser |
| `stealth` | false | Also try the browser worker's stealthy tier when its normal one is refused (a bot check, a sign-in page, an error) or gives fewer than `minWords` words; needs `useBrowser` |
| `minWords` | 120 | Fewer words than this from a plain request sends the page to the browser; fewer still after that, and the answer warns |
| `fetchTimeoutSeconds`, `browserTimeoutSeconds`, `browserSettleSeconds` | 30, 45, 3 | Time for a request, for a page to load, and for its scripts after that |
| `maxDownloadMb` | 40 | The largest page or file fetched. The `web` worker's `max_response_bytes` (5 MiB by default) applies too: raise both for large PDFs |
| `mediaSites` | `[]` | More host names whose links are video or audio |
| `retryFailedSeconds` | 30 | A failed read of a link is answered as it is for this long, even to `fresh: true`, so a caller looping on `fresh` starts no new read (a browser, a transcript job) more often than this per link; at most 60, the least time a failure is remembered |

Whether audio is put into words, how long it may be, and the limits of the container are the media worker's settings.

### Moving from 0.1

Until 0.1 the reader ran the media tools itself. Their settings and environment are the media worker's now, under its own names, and stored values are not carried over: set them again on the media worker's entry.

| 0.1 reader | Media worker |
| --- | --- |
| `transcribe` | `speech` |
| `maxAudioMinutes`, `fineModelMinutes` | the same names |
| `mediaTimeoutMinutes`, `mediaCpus`, `mediaMemoryGb` | `timeoutMinutes`, `cpus`, `memoryGb` |
| `READER_CONTAINER_COMMAND`, `READER_CONTAINER_ARGS`, `READER_MEDIA_IMAGE`, `READER_MEDIA_CONCURRENCY` | `MEDIA_CONTAINER_COMMAND`, `MEDIA_CONTAINER_ARGS`, `MEDIA_IMAGE`, `MEDIA_CONCURRENCY` |

The image is `media:1`, built from `workers/media/container`. A stored reader entry that still holds the old settings is read as before; the old keys are ignored.

## What it reads

| The link is | How it is read | Typical time |
| --- | --- | --- |
| A web page | Fetched by the `web` worker, reduced to its main content by [defuddle](https://github.com/kepano/defuddle) | 1 s |
| A page that needs JavaScript, or refuses a plain request | Rendered by the `browser` worker, then the same extraction | 5 s |
| A PDF | `pdf::to-markdown` | 1 s |
| A Word, PowerPoint, Excel, OpenDocument, RTF or EPUB file | `document::to-markdown` | 1 s |
| A YouTube video, or video and audio on the sites [yt-dlp](https://github.com/yt-dlp/yt-dlp) knows | `media::transcript` of the [media worker](https://github.com/JustYannicc/iii-workers/tree/main/workers/media): its captions; without captions, the audio put into words by a local Whisper model | 10 s with captions; about 8 s per minute of audio without |
| A post on X | The post and its thread, through [FxTwitter](https://github.com/FxEmbed/FxEmbed) | 1 s |
| Plain text, JSON, Markdown | Returned as it is | 1 s |

The kind is decided from the link where the link says it (a YouTube address, a post's address, a media file) and from the answer otherwise: a link that turns out to be a PDF is read as a PDF, and a page that says it is a video is handed to the media worker.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `reader::read` | `{ link, offset?, max_chars?, wait_seconds?, timestamps?, fresh? }` | The text with `title`, `url`, `kind`, `warnings` and the `steps` taken, or `status: "working"` |
| `reader::status` | `{}` | Which kinds of link can be read on this engine now, and what is missing |

```sh
pnpm call reader::read '{"link":"https://en.wikipedia.org/wiki/Podman"}'
pnpm call reader::read '{"link":"https://www.youtube.com/watch?v=jNQXAC9IVRw","timestamps":true}'
pnpm call reader::status
```

### Long reads

An hour of audio without captions takes minutes, and a call in iii times out after 30 seconds unless the caller says otherwise. So a read does not belong to the call that started it:

- `reader::read` refuses a call with a field it does not take, names the field and reads nothing.
- `reader::read` waits `wait_seconds` (the `waitSeconds` setting, 20 by default) and then answers `status: "working"` with the `stage` it is in, the `steps` so far and, where it can tell, `expected_seconds`. For video and audio the stage is the media worker's.
- Call again with the same link without `fresh` as often as needed, joining the same read each time.
- Or, if you can observe, [observe `reader::on-read-finished`](#events) for the `id` in the working answer.
- A caller that would rather block passes a larger `wait_seconds` and a call timeout above it.

Nothing is fetched or looked up before that wait starts, so the answer comes within `wait_seconds` whatever the link is.

A complete read can also be kept on the reader's disk (`keepPageHours`, `keepMediaHours`, `keepPostHours`), so asking again is free and `cached` says so. What has outlived its keep time is deleted. `fresh: true` reads again; a read that ended within the last minute is fresh enough, so polling with `fresh` does not restart the read being waited for.

### Long texts

One answer returns at most `max_chars` characters (the `maxChars` setting, 60,000 by default), cut at a line end. `total_chars` is the whole length; when `next_offset` is not null, call again with `offset` set to it. The parts come from the kept read.

### What the answer tells you

- `kind`: `page`, `pdf`, `document`, `video`, `audio`, `post` or `text`.
- `url`: where the text came from after redirects. `title`, `author`, `published`, `site`, `language`, `description` and `duration_seconds` where they are known, `null` where they are not. `text` is the content alone: put the title and source around it yourself when you hand it to a model.
- `warnings`: what limits trust in the text. A transcript made by a speech model or from automatic captions says so here; so does a PDF with pages that are scans, a page with very little on it, a page the browser could not open, and one it handed over only in part (it gives at most 64 KB of HTML). A page with enough words of its own that says it has a video or audio (`og:video`, `og:audio`, or an `og:type` of video) is read as its text, with a warning that the recording was not; a player the page does not declare this way goes unmentioned.
- `complete`: `false` when part of it is known to be missing. Such a read stays in memory for ten minutes and is never written to disk.
- `paywalled`: `true` when the publisher marks the article as not free to read; the text is then only what was shown.
- `notes`: plain facts about the read, such as its page count or that a browser was used.
- `steps`: everything the reader tried, in order, each with its time and what it gave. A failed step is why a later one ran. The media worker's steps are among them, named `media: …`.

### When it cannot

A read that fails does so with `ReadFailed`: a `reason` to branch on, a `message` in plain words and the `steps` up to there.

| `reason` | Means |
| --- | --- |
| `not_a_link` | The input is not an http(s) address. The reader does not search. |
| `blocked_address` | The link, or a redirect on its way, points at the reader's host, a private network or a tailnet address. |
| `not_found` | The site says there is nothing there, or the name does not exist. |
| `refused` | A sign-in page, a bot check, a consent wall, a rate limit or another refusal (HTTP 4xx) that the reader did not get past. A sign-in page is a short page with a password field at a sign-in address (`/login`, `/signin`, `/users/sign_in`, `wp-login.php` and the like) or host (`login.`, `accounts.`, `sso.` and the like), or at such a host under a sign-in title. A title alone, a site's own password box beside a short article, or a short page about signing in is read (in a browser too, when the plain request gave little), and under `minWords` words it carries a warning: that it may need a sign-in, or, when the browser could not open it, that it is likely not whole. |
| `no_text` | It was opened and holds nothing to read: a scan, a video without speech, a live stream. |
| `too_large` | Larger than `maxDownloadMb`, a page with no text in the first 64 KB the browser hands over, or audio longer than the media worker's `maxAudioMinutes`. |
| `timeout` | It did not answer in time. |
| `unavailable` | A worker the link needs is missing, the media worker among them, or the media worker's container is not held to the internet, which every video and audio read needs where the reader refuses private addresses, its default (`MEDIA_CONTAINER_ARGS`); `reader::status` says which. |
| `failed` | Anything else, the site's own errors (HTTP 5xx) among them. |

A failure is remembered, so callers that ask again get it at once: for a minute when it may pass (`timeout`, `failed`, `unavailable`), for ten when it will not. `fresh: true` tries again once the failure is `retryFailedSeconds` old (30 by default). For a video or audio that could be opened and not read, the message names it: its title, who made it, how long it is.

## Events

**Ask first, and observe only when the answer is that the read is still running:**

1. Call `web::fetch` or `reader::read` as always. Most links answer at once, and nothing more is needed.
2. Still reading: observe `reader::on-read-finished`, filtered on `input.id` = the `id` in the working answer or in the timeout message.
3. Once the observer is active, call once more, in case the read ended meanwhile: nothing is replayed. Still reading: wait for the event.

Without a filter an observer gets the end of every long read of every caller, which is for a program that wants them all.

The reader raises the private `reader::on-read-finished` once per read that answered `working`, however many callers joined it. A read that answered everyone immediately raises nothing. The result is ready when the event is raised. Call the same function promptly with the same link, format and offset, leaving out `fresh`. If you cannot observe or the timeout message has no id, call again as needed.

| Field | Meaning |
| --- | --- |
| `id` | Random for each new read, shared by its callers, independent of the link |
| `event_id` | `reader:finished:<id>`. Ignore deliveries with an id you already handled |
| `status`, `reason` | `done` with `null`, or `failed` with a [failure name](#when-it-cannot), including `timeout` |
| `kind`, `at` | Kind of content if known, otherwise `null`, and the time the read ended in ISO 8601 |

The event carries no link, title, text or error message. Delivery is best effort. If the worker stops mid-read, no event comes. Then read once more.

The worker remembers successes (including incomplete reads) and most failures in memory for ten minutes. It remembers `timeout`, `failed` and `unavailable` for one minute. After that, a call uses a still-valid copy on disk if available, otherwise it starts a new read. Only complete reads can go to disk, subject to the keep settings. A restart clears memory and `fresh` can replace a result [sooner](#long-reads).

## Behind web::fetch

`reader::web::fetch` is the reader as a backend of `web`. When `web`'s `page_reader` setting names this worker, `web::fetch` asks it about a plain page-reading request (`format` `markdown` or `text`) after checking the link against its own address guard, and the reader:

- **reads it**, and answers with `web::fetch`'s success envelope: `content_type: "text/markdown"`, `transformed: "markdown"`, the text in `body` under a heading (its title; what it is, its site, author, date and length; the address it came from; when it was read, which for a kept copy is up to its keep time ago, and that `fresh: true` reads it again; and, as quoted lines, what limits trust in it), and the same as fields under `reader`: `kind`, `site`, `author`, `published` and `duration_seconds` where known, `complete`, `paywalled` and `warnings`. `body` holds at most `max_bytes`; a transcript gives the time of each paragraph. A link that led elsewhere has `final_url` and, in `redirect_chain`, the link and the redirects of the page's own fetch (not the hops of a chain of short links, nor those of a page that turned out to be a video). The caller's content-negotiation headers (`accept-language` among them) are ignored: a link is read the same way whatever they say.
- **is still reading** when the caller's time is nearly spent, and answers `{ ok: false, error: "timeout" }` with the event name and read id in the message. Call again with the same url, format and offset. If the reader ran out of time before finding the read, the message has no id.
- **says why it could not read the link** on a first window (the site's error or refusal, a sign-in page, no text, a worker missing): `{ ok: false, error, message }` with its `ReadFailed` reason as `error` (`timed_out` for a read that ran out of time, since `web` takes `timeout` for still reading). `web` then answers with its own fetch and sets that beside it as `reader_error`. `format: "text"` is read as `markdown` is, and answered in Markdown, which is text (`content_type` says so): a PDF or a video asked for as text would otherwise come back as bytes or a player page.
- **says what a video or audio link is** when the media worker cannot read it here (`unavailable`): a short Markdown text naming the link, `media::transcript` as what reads it, and what to look at: `media::status` and `MEDIA_CONTAINER_ARGS` when the container's network is what is missing, else `reader::status`. The media worker's own words are not repeated. A plain fetch would give only the player page.

It is for `web` alone, and never looser than `web`'s own address guard:

- A caller the engine names as anything but `web` gets a pass (`{ "pass": true }`), as does a request with `web`'s own options; agents are denied it in `iii-permissions.yaml` and in `agent-guard`'s defaults.
- A reader whose host may open private addresses (`READER_ALLOW_PRIVATE_ADDRESSES`) answers every request with a pass, so `web` reads it with its own guard.
- Every redirect on the way is checked as the link is, and video and audio go to the media worker with `strict`, which refuses private addresses, redirects included, whatever its own host allows, and starts no job unless its container's network is held to the internet (`MEDIA_CONTAINER_ARGS`). Where it is not, a video or audio link, and any link on a site the reader takes for one (a media site, a file ending such as `.mp3`), is answered as above; a page that turns out to have a video on it comes back as its own text, with a warning when that text is short, and a page with none of its own whose video the media worker cannot read is answered as above.

With `offset` (a `web` with `page_reader` forwards it), the answer is a window of the body one answer gives, the heading and the reader's text: it starts `offset` bytes of UTF-8 in and holds at most `max_bytes` bytes, both ends on character boundaries, as `web` cuts its own windows (a `max_bytes` smaller than one character gets the character whole, which `web` keeps, so the paging moves on), and has `next_offset` while the text goes on, or null at its end. Its offsets count in the reader's text, not the plain fetch's; `web` marks its answers `page_reader: true`. Later windows are kept to the text of the first as far as the reader can tell: it remembers what it gave `web` for each link (the read, or its note about a video), the last 10,000 links, until it restarts, and forgets a link when its first window fails. Past the first window, a link it gave nothing for was `web`'s own from the first window and is passed; one whose read is gone, is being read again, was read again since, or fails is answered `{ ok: false, error: "failed" }`, and `web` returns an error instead of another text; a note goes on being the note. It cannot tell everything: after a restart later windows are passed, and `web`'s answers stop being marked; and since the memory is per link and `web` says neither who is calling nor whether it used an answer, another caller's first window of the same link can change what a caller already paging gets (windows of a new read, `web`'s plain fetch, or the reader's text after `web`'s), as can a reader answer that reached `web` too late to be used, and a later window asked with too little time for `web` to ask a reader at all (`timeout_ms` under about 4.3 s), which `web` fetches plainly. A caller that sees `page_reader: true` come or go reads again from 0. Without `offset`, a text longer than `max_bytes` is cut and says so.

`web` must refuse this host's own addresses: stock `web` fetches loopback unless its `allow_loopback` setting is false, and through it a link would reach the engine's own ports. Set it to false. `reader::status` asks `web::fetch` for `http://127.0.0.1:0/` and reports web pages, and everything read through `web`, not ready when `web` does not refuse it, or cannot be asked.

### What a caller of web::fetch gets

With a `web` whose page-reader protocol carries them (the `web` change on the [`web/page-reader`](https://github.com/JustYannicc/workers/tree/web/page-reader/web) branch), a caller of `web::fetch` gets what `reader::read` gives:

| `reader::read` gives | Through `web::fetch` |
| --- | --- |
| `kind`, `site`, `author`, `published`, `duration_seconds`, `complete`, `paywalled`, `warnings` | The same, under `reader` on an answer marked `page_reader: true`; and, as before, a line and quoted lines at the top of the body |
| The `ReadFailed` reason and its message | On the first window, `reader_error: { error, message }` beside `web`'s own fetch (`timed_out` for `timeout`), its message a fixed sentence for the reason: what a tool or another worker answered (a program's error output, a site's words) is not repeated, and the read's own wide event keeps the reason alone; `web` sets `timeout` or `failed` there itself when the reader ran late, its call failed, or its answer was not usable. A later window's failure is `web`'s `transport_error`, as before |
| `read_at` | The line `Read … UTC` in the body's heading, so on the first window; `web` passes on no field for it |
| `fresh: true` | `fresh: true` on a first window (no `offset`, or 0): the door reads the link again, or tries a remembered failure again, as `reader::read` does: a successful read that finished in the last minute is fresh enough, and a failure is tried again only once it is `retryFailedSeconds` (30 by default) old, so a caller looping on `fresh` starts no more than one read of a failing link that often |

Every string the door sends is well formed (a lone surrogate becomes U+FFFD, which takes the same bytes), so `web` takes the answer rather than falling back. `web` passes on those fields alone, each of its type and cut to size, and leaves out any other the reader sends. `reader` counts against `max_bytes`: the door gives it at most a quarter whole, or at most half with its warnings left to the body's heading, leaves it out past that, and holds the body to what is left; `web` keeps the body whole within `max_bytes` and gives `reader` what the body leaves, so the answer's body and `reader` together fit `max_bytes`, and a reader that fills `max_bytes` with its body loses the account, never its `next_offset`. A `web` built before that protocol drops `reader` and `fresh` and answers a failure with its plain fetch alone, as it answered a pass: nothing breaks, the fields are only missing.

On an engine where agents are denied `reader::read` and `web`'s `page_reader` names this worker, an agent goes by those fields. An answer marked `page_reader: true` is the reader's, and `reader.complete`, `reader.paywalled` and `reader.warnings` say how far to trust it. An unmarked answer with `reader_error` is `web`'s fetch (or its `timeout`, when too little time was left for it) after the reader could not read the link, and `reader_error` says why (`refused` for a sign-in page, a bot check or a site's refusal): the agent uses `web`'s text when it holds what was asked, asks again when it is `timeout` (the reader ran late), and otherwise says why and gives the person the link. An unmarked answer without `reader_error` was not read by the reader: it passed (a reader whose host may open private addresses passes everything), or, more often, it was not asked, which happens with a `web` without a page reader or these fields, for a read that is not a plain page read (`format` `markdown` or `text`; a GET with no `body` or `json` that follows redirects; none of `content_filter`, `target_elements`, `excluded_tags`, `include_links: true`, `include_media: true`; no headers but `accept`, `accept-language` and `user-agent`; no user or password in the link), for a `timeout_ms` that leaves the reader too little time (`web` holds back at least 3 s for its own fetch, counts its address lookup against the rest, and asks the reader only when at least 1.3 s remain, so under about 4.3 s, or more with a slow lookup), or when the reader is not running: the agent asks again as a plain page read with `web`'s default `timeout_ms`, and `reader::status` says whether the reader runs.

## What it needs

The reader does the routing, the article extraction and the text of a transcript; everything else is another worker's job, called over the engine.

| For | It calls | Without it |
| --- | --- | --- |
| Every request | `web::fetch` (iii's `web` worker) | Nothing but video and audio can be read |
| Pages that need a browser | `browser::dynamic-fetch` (iii's `browser` worker, with a Chromium: `browser::chromium::install`) | Such pages come back thin, with a note |
| PDFs | `pdf::to-markdown` | PDFs fail with `unavailable` |
| Office files | `document::to-markdown` | They fail with `unavailable` |
| Settings | `configuration::*` (part of the engine) | The worker runs on the defaults until it can read them |
| Video and audio | `media::transcript` ([media](https://github.com/JustYannicc/iii-workers/tree/main/workers/media)) | They fail with `unavailable`; pages, files and posts still read |

```sh
iii call compose::add worker=web
iii call compose::add worker=browser && iii call browser::chromium::install
iii call compose::add worker=pdf
iii call compose::add worker=document
```

The media worker runs yt-dlp, ffmpeg and whisper.cpp in a container on its own host and needs an image built there: see [its README](https://github.com/JustYannicc/iii-workers/tree/main/workers/media#what-it-needs). The reader only calls it.

### The reader's host

What belongs to the machine and not to how the reader reads comes from the worker's environment, read once at start. These are not settings on purpose: a setting can be changed by anyone who may call `configuration::set`, and these decide what runs on the host.

| Variable | Default | For |
| --- | --- | --- |
| `READER_DATA_DIR` | `data/reader` | Where kept reads are stored, relative to the working directory |
| `READER_ALLOW_PRIVATE_ADDRESSES` | `false` | Let links point at the host, private networks and tailnet addresses |

### Network

`reader::read` opens whatever address it is given, from the reader's host. Three things keep a caller from using it to reach what only that host can reach:

1. **The reader checks every address before it is opened** (the `address-guard` package). The host of the link is resolved, and an address that is not public fails with `blocked_address`: the host itself, a private network, the carrier-grade range tailnets use (100.64.0.0/10), and every IPv6 form of those. The reader follows redirects itself, one request at a time, and checks each target the same way; a shortened link is followed by asking only the shortener. The address a browser ends up at is checked before its page is used. <!-- check-public: allow the carrier-grade NAT range as a whole, which names no machine -->
2. **Set `allow_loopback: false` in the `web` worker's configuration.** The reader looks a name up, and the `web` worker looks it up again when it connects. A name that changes its answer in between passes the reader's check; the `web` worker then pins the address it validated against its own list, which refuses private networks, and loopback only with that setting. It refuses the carrier-grade range tailnets use as well. `reader::status` reports web pages not ready while `web` fetches this host's own addresses. <!-- check-public: allow the carrier-grade NAT range as a whole, which names no machine -->
3. **Video and audio go to the media worker**, which checks the address the same way (the `address-guard` package) and keeps its container on a network that reaches the internet only: see [its README](https://github.com/JustYannicc/iii-workers/tree/main/workers/media#network).

**Testing the guard.** The tests in `tests/` use documentation addresses (`203.0.113.0/24`, `2001:db8::/32`) and the first numbers of the reserved ranges, against stand-ins in the test process: nothing leaves the machine. To try it on a running engine, give `reader::read` a reserved address as the link: `http://127.0.0.1/`, `http://192.168.0.0/`. Do not use the host's own name or address with a public redirect or echo service to see a redirect refused: that service is handed the address. The redirect path is the same code the tests cover. <!-- check-public: allow reserved and documentation addresses, nobody's machine -->

YouTube and many video sites refuse datacenter addresses with a "sign in to confirm you're not a bot" page; such reads fail with `refused`. Neither the reader nor the media worker passes cookies or an account.

## What it does not do

- **Search.** It reads a link. Search belongs to a search worker; none is on the iii registry yet.
- **Read text in pictures.** A scanned PDF fails with `no_text`; `document::ocr` can read one, at a model's price per page.
- **Get past sign-ins, captchas or paywalls.** It says `refused`, or returns what was shown with `paywalled: true`.
- **Click through consent walls.** A consent banner over a page is ignored by the extraction; a page that is only a consent wall fails with `refused`.
- **Profiles, searches and lists on X**, live streams, and playlists as a whole. Posts come from FxTwitter alone: when it is down, posts fail.
- **Download video, or hand back timed segments.** That is the media worker's: `media::download`, `media::transcript`.
- **Survive a restart mid-read.** Reads under way live in the worker's memory, and a restart cuts them. A caller waiting at that moment gets a failure it can retry: `ReadFailed` with reason `failed` saying the reader was stopped, or `CallFailed` with code `interrupted` when the worker went first. Calling again starts the read over. Complete reads saved to disk survive.

## Observability

Three wide events tell what happened, each with a job of its own:

- **Every call** of `reader::read` is one (`action: "reader::read"`): what was asked and what was answered, with `reader.id`, `reader.link`, `reader.way`, `reader.status`, `reader.kind`, `reader.cached` and `reader.complete`.
- **Every read actually performed** is one more (`action: "reader.read"`), in the trace of the call that started it: each step with its time and what it gave, and how the read ended. A read that outlives its caller ends there.
- **Every read as its callers saw it** is a session (`action: "reading"`): one event across all the calls that started or waited for the read, with how many there were (`reader.calls`), the traces they ran in, and the outcome. Each of those calls' events carries `session.reading.{id,trace}`, so a call that answered `working` leads to how its read ended. `reader.outcome` is `success`, `failure`, or `stopped` when the worker was stopped under the read. The session lives in iii's `state` worker: a read whose worker was killed outright leaves a session that comes out three hours later as `end: "idle"` with no outcome.

```sh
pnpm call reader::read '{"link":"https://en.wikipedia.org/wiki/Podman"}'   # prints the trace id
pnpm call engine::logs::list '{"trace_id":"<trace id>"}'                   # the call and the read
```

The worker waits up to ten seconds at start for its stored settings before it serves anything, so that no call in its first moments runs on defaults a person has overridden. With the configuration worker away, that is ten seconds in which `reader::read` is not there yet.

## Run

```sh
pnpm --filter reader dev      # against the engine in III_URL
pnpm --filter reader test
```
