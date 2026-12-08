# signalbox-reader

Give it a link, get back what the link says: readable Markdown with its title, its source and what kind of thing it was. One function, `reader::read`, for any agent, workflow or app on the engine, so nothing else has to know whether a link is an article, a PDF, a video or a post.

## Install

```sh
iii call compose::add worker=signalbox-reader worker=signalbox-media
```

`signalbox-media` reads video and audio; without it, pages, files and posts still read. It needs an image built on its host first: see [its README](https://github.com/JustYannicc/iii-workers/tree/main/workers/media#what-it-needs). The stock workers the reader calls (`web`, `browser`, `pdf`, `document`) are added as [What it needs](#what-it-needs) shows.

## Quickstart

```sh
iii call reader::read link=https://en.wikipedia.org/wiki/Podman
# { "status": "done", "kind": "page", "title": "…", "url": "https://en.wikipedia.org/wiki/Podman", "text": "…", "total_chars": …, "next_offset": null, "warnings": [], "steps": [ … ], … }

iii call reader::read link=https://www.youtube.com/watch?v=jNQXAC9IVRw timestamps=true
# { "status": "done", "kind": "video", "text": "[0:00] …", "warnings": [ … ], … }

iii call reader::status
# { "abilities": [ { "reads": "…", "ready": true, "note": "…" }, … ] }
```

A read that takes longer than `wait_seconds` answers `{ "status": "working", "stage": "…", … }`: call again with the same link for the text ([Long reads](#long-reads)).

## Configuration

Every setting can be changed while the worker runs, with `configuration::set` on the entry `signalbox-reader` (the container's name under Compose, such as `default-reader`).

| Setting | Default | For |
| --- | --- | --- |
| `waitSeconds` | 20 | How long `reader::read` waits before answering `working` |
| `maxChars` | 60000 | Characters one answer returns |
| `keepPageHours`, `keepMediaHours`, `keepPostHours` | 24, 8760, 1 | How long a read is kept, by kind; 0 keeps nothing. The media worker keeps its transcripts too, by its own `keepTextHours` |
| `useBrowser` | true | Open pages a plain request cannot read in the browser |
| `stealth` | false | Also try the browser worker's stealthy tier on a bot check |
| `minWords` | 120 | Fewer words than this from a plain request sends the page to the browser; fewer still after that, and the answer warns |
| `fetchTimeoutSeconds`, `browserTimeoutSeconds`, `browserSettleSeconds` | 30, 45, 3 | Time for a request, for a page to load, and for its scripts after that |
| `maxDownloadMb` | 40 | The largest page or file fetched. The `web` worker's `max_response_bytes` (5 MiB by default) applies too: raise both for large PDFs |
| `mediaSites` | `[]` | More host names whose links are video or audio |

Whether audio is put into words, how long it may be, and the limits of the container are the media worker's settings.

### Moving from 0.1

Until 0.1 the reader ran the media tools itself. Their settings and environment are the media worker's now, under its own names, and stored values are not carried over: set them again on the media worker's entry.

| 0.1 reader | Media worker |
| --- | --- |
| `transcribe` | `speech` |
| `maxAudioMinutes`, `fineModelMinutes` | the same names |
| `mediaTimeoutMinutes`, `mediaCpus`, `mediaMemoryGb` | `timeoutMinutes`, `cpus`, `memoryGb` |
| `READER_CONTAINER_COMMAND`, `READER_CONTAINER_ARGS`, `READER_MEDIA_IMAGE`, `READER_MEDIA_CONCURRENCY` | `MEDIA_CONTAINER_COMMAND`, `MEDIA_CONTAINER_ARGS`, `MEDIA_IMAGE`, `MEDIA_CONCURRENCY` |

The image is `signalbox-media:1`, built from `workers/media/container`. A stored reader entry that still holds the old settings is read as before; the old keys are ignored.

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

- `reader::read` waits `wait_seconds` (the `waitSeconds` setting, 20 by default) and then answers `status: "working"` with the `stage` it is in, the `steps` so far and, where it can tell, `expected_seconds`. For video and audio the stage is the media worker's.
- The read keeps running. **Call `reader::read` again with the same link**: it joins the read under way and returns the text when it is there. Nothing is started twice, however many callers ask.
- A caller that would rather block passes a larger `wait_seconds` and a call timeout above it.

Nothing is fetched or looked up before that wait starts, so the answer comes within `wait_seconds` whatever the link is.

A finished read is kept on the reader's disk (`keepPageHours`, `keepMediaHours`, `keepPostHours`), so asking again is free and `cached` says so. What has outlived its keep time is deleted. `fresh: true` reads again; a read that ended within the last minute is fresh enough, so polling with `fresh` does not restart the read being waited for.

### Long texts

One answer returns at most `max_chars` characters (the `maxChars` setting, 60,000 by default), cut at a line end. `total_chars` is the whole length; when `next_offset` is not null, call again with `offset` set to it. The parts come from the kept read.

### What the answer tells you

- `kind`: `page`, `pdf`, `document`, `video`, `audio`, `post` or `text`.
- `url`: where the text came from after redirects. `title`, `author`, `published`, `site`, `language`, `description` and `duration_seconds` where they are known, `null` where they are not. `text` is the content alone: put the title and source around it yourself when you hand it to a model.
- `warnings`: what limits trust in the text. A transcript made by a speech model or from automatic captions says so here; so does a PDF with pages that are scans, a page with very little on it, and a page the browser could not open.
- `complete`: `false` when part of it is known to be missing. Such a read is answered and not kept.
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
| `refused` | A sign-in, a bot check, a consent wall, a rate limit or another refusal (HTTP 4xx) that the reader did not get past. |
| `no_text` | It was opened and holds nothing to read: a scan, a video without speech, a live stream. |
| `too_large` | Larger than `maxDownloadMb`, or audio longer than the media worker's `maxAudioMinutes`. |
| `timeout` | It did not answer in time. |
| `unavailable` | A worker the link needs is missing, the media worker among them; `reader::status` says which. |
| `failed` | Anything else, the site's own errors (HTTP 5xx) among them. |

A failure is remembered, so callers that ask again get it at once: for a minute when it may pass (`timeout`, `failed`, `unavailable`), for ten when it will not. `fresh: true` tries again at once. For a video or audio that could be opened and not read, the message names it: its title, who made it, how long it is.

## What it needs

The reader does the routing, the article extraction and the text of a transcript; everything else is another worker's job, called over the engine.

| For | It calls | Without it |
| --- | --- | --- |
| Every request | `web::fetch` (iii's `web` worker) | Nothing but video and audio can be read |
| Pages that need a browser | `browser::dynamic-fetch` (iii's `browser` worker, with a Chromium: `browser::chromium::install`) | Such pages come back thin, with a note |
| PDFs | `pdf::to-markdown` | PDFs fail with `unavailable` |
| Office files | `document::to-markdown` | They fail with `unavailable` |
| Settings | `configuration::*` (part of the engine) | The worker runs on the defaults until it can read them |
| Video and audio | `media::transcript` ([signalbox-media](https://github.com/JustYannicc/iii-workers/tree/main/workers/media)) | They fail with `unavailable`; pages, files and posts still read |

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
2. **Set `allow_loopback: false` in the `web` worker's configuration.** The reader looks a name up, and the `web` worker looks it up again when it connects. A name that changes its answer in between passes the reader's check; the `web` worker then pins the address it validated against its own list, which refuses private networks, and loopback only with that setting. It does not refuse the tailnet range: on a tailnet host, do not give `reader::read` to callers you would not let onto the tailnet.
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
- **Survive a restart mid-read.** Reads under way live in the worker's memory, and a restart cuts them. A caller waiting at that moment gets a failure it can retry: `ReadFailed` with reason `failed` saying the reader was stopped, or `CallFailed` with code `interrupted` when the worker went first. Calling again starts the read over. Finished reads are on disk and survive.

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
pnpm --filter signalbox-reader dev      # against the engine in III_URL
pnpm --filter signalbox-reader test
```

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | The functions' contracts, which callers import |
| `src/read.ts`, `src/readings.ts`, `src/ways.ts` | The handler; reads that outlive their call; which way a link is read |
| `src/link.ts`, `src/guard.ts`, `src/fetch.ts` | Routing by the link alone; the address check (`address-guard`); requests that check every redirect |
| `src/web.ts`, `src/extract.ts`, `src/files.ts` | Pages, article extraction, PDFs and office files |
| `src/media.ts`, `src/transcript.ts` | Video and audio through `media::transcript`; its segments as paragraphs |
| `src/post.ts` | Posts on X |
| `src/upstream.ts`, `src/upstream-contracts.ts` | The other workers' functions the reader calls |
| `src/settings.ts`, `src/host.ts`, `src/store.ts` | Settings; the host's environment; kept reads |
