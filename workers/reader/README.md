# signalbox-reader

Give it a link, get back what the link says: readable Markdown with its title, its source and what kind of thing it was. One function, `reader::read`, for any agent, workflow or app on the engine, so nothing else has to know whether a link is an article, a PDF, a video or a post.

| The link is | How it is read | Typical time |
| --- | --- | --- |
| A web page | Fetched by the `web` worker, reduced to its main content by [defuddle](https://github.com/kepano/defuddle) | 1 s |
| A page that needs JavaScript, or refuses a plain request | Rendered by the `browser` worker, then the same extraction | 5 s |
| A PDF | `pdf::to-markdown` | 1 s |
| A Word, PowerPoint, Excel, OpenDocument, RTF or EPUB file | `document::to-markdown` | 1 s |
| A YouTube video, or video and audio on the sites [yt-dlp](https://github.com/yt-dlp/yt-dlp) knows | Its captions; without captions, the audio put into words by [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | 10 s with captions; about 8 s per minute of audio without |
| A post on X | The post and its thread, through [FxTwitter](https://github.com/FxEmbed/FxEmbed) | 1 s |
| Plain text, JSON, Markdown | Returned as it is | 1 s |

The kind is decided from the link where the link says it (a YouTube address, a post's address, a media file) and from the answer otherwise: a link that turns out to be a PDF is read as a PDF, and a page that says it is a video is handed to the media tools.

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

- `reader::read` waits `wait_seconds` (the `waitSeconds` setting, 20 by default) and then answers `status: "working"` with the `stage` it is in, the `steps` so far and, where it can tell, `expected_seconds`.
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
- `steps`: everything the reader tried, in order, each with its time and what it gave. A failed step is why a later one ran.

### When it cannot

A read that fails does so with `ReadFailed`: a `reason` to branch on, a `message` in plain words and the `steps` up to there.

| `reason` | Means |
| --- | --- |
| `not_a_link` | The input is not an http(s) address. The reader does not search. |
| `blocked_address` | The link, or a redirect on its way, points at the reader's host, a private network or a tailnet address. |
| `not_found` | The site says there is nothing there, or the name does not exist. |
| `refused` | A sign-in, a bot check, a consent wall, a rate limit or another refusal (HTTP 4xx) that the reader did not get past. |
| `no_text` | It was opened and holds nothing to read: a scan, a video without speech, a live stream. |
| `too_large` | Larger than `maxDownloadMb`, or audio longer than `maxAudioMinutes`. |
| `timeout` | It did not answer in time. |
| `unavailable` | A worker or the media tools are missing; `reader::status` says which. |
| `failed` | Anything else, the site's own errors (HTTP 5xx) among them. |

A failure is remembered, so callers that ask again get it at once: for a minute when it may pass (`timeout`, `failed`, `unavailable`), for ten when it will not. `fresh: true` tries again at once. For a video or audio that could be opened and not read, the message names it: its title, who made it, how long it is.

## What it needs

The reader does the routing, the article extraction and the transcript; everything else is another worker's job, called over the engine.

| For | It calls | Without it |
| --- | --- | --- |
| Every request | `web::fetch` (iii's `web` worker) | Nothing but video and audio can be read |
| Pages that need a browser | `browser::dynamic-fetch` (iii's `browser` worker, with a Chromium: `browser::chromium::install`) | Such pages come back thin, with a note |
| PDFs | `pdf::to-markdown` | PDFs fail with `unavailable` |
| Office files | `document::to-markdown` | They fail with `unavailable` |
| Settings | `configuration::*` (part of the engine) | The worker runs on the defaults until it can read them |
| Video and audio | Podman on the reader's own host, and the image below | They fail with `unavailable` |

```sh
iii call compose::add worker=web
iii call compose::add worker=browser && iii call browser::chromium::install
iii call compose::add worker=pdf
iii call compose::add worker=document
```

### The media tools

yt-dlp, ffmpeg and whisper.cpp run in a container, never on the host: they parse whatever a link serves. The reader starts one container per read with rootless [Podman](https://podman.io) (`podman run`), runs the programs in it with `podman exec`, and removes it; nothing of the host is mounted, all capabilities are dropped, and the container ends by itself after `mediaTimeoutMinutes` if the worker dies. Build the image once on the reader's host from the [Containerfile](https://github.com/JustYannicc/iii-workers/blob/main/workers/reader/container/Containerfile) in the worker's repository; it is not part of the registry bundle:

```sh
git clone https://github.com/JustYannicc/iii-workers && cd iii-workers
podman build -t signalbox-reader-media:1 workers/reader/container
```

It pins every download by checksum and is about 1.4 GB, most of it the two speech models. YouTube breaks old yt-dlp versions within weeks: when videos start failing, raise `YT_DLP_VERSION` and its checksum and build again. The command line is Podman's; Docker lacks two of the flags used and is not supported.

The host needs an x86-64 processor with AVX2 for the speech model. Putting audio into words uses `mediaCpus` cores: about ten seconds per minute of audio with the better model (`small`, used up to `fineModelMinutes`) and four with the faster one (`base`).

Because of that container, the reader runs as a process on its host, not inside iii's own virtual machine for bundles. Under Compose, say so:

```yaml
reader:
  worker: package://signalbox-reader
  version: "0.1.0"
  scripts:
    run: node dist/index.js
  environment:
    READER_CONTAINER_COMMAND: /usr/bin/podman
```

**Why the speech model is local.** iii has two transcription functions, and neither fits here yet. `router::transcribe` takes the audio as base64 in one message and is served by paid providers only; `voice::transcribe` takes WAV alone, 10 MiB by default, which is five minutes. An hour of audio as the speech model wants it is 115 MB. whisper.cpp beside ffmpeg in the same container needs no key and no transfer.

### The reader's host

What belongs to the machine and not to how the reader reads comes from the worker's environment, read once at start. These are not settings on purpose: a setting can be changed by anyone who may call `configuration::set`, and these decide what runs on the host.

| Variable | Default | For |
| --- | --- | --- |
| `READER_CONTAINER_COMMAND` | `podman` | The container program, or the path to it |
| `READER_CONTAINER_ARGS` | `[]` | Extra arguments for `podman run`, as a JSON array; see Network |
| `READER_MEDIA_IMAGE` | `localhost/signalbox-reader-media:1` | The media tools' image |
| `READER_DATA_DIR` | `data/reader` | Where kept reads are stored, relative to the working directory |
| `READER_MEDIA_CONCURRENCY` | `2` | How many video or audio links are worked on at once; the rest wait their turn |
| `READER_ALLOW_PRIVATE_ADDRESSES` | `false` | Let links point at the host, private networks and tailnet addresses |

### Network

`reader::read` opens whatever address it is given, from the reader's host. Three things keep a caller from using it to reach what only that host can reach:

1. **The reader checks every address before it is opened.** The host of the link is resolved, and an address that is not public fails with `blocked_address`: the host itself, a private network, the carrier-grade range tailnets use (100.64.0.0/10), and every IPv6 form of those. The reader follows redirects itself, one request at a time, and checks each target the same way; a shortened link is followed by asking only the shortener. The address a browser ends up at is checked before its page is used. <!-- check-public: allow the carrier-grade NAT range as a whole, which names no machine -->
2. **Set `allow_loopback: false` in the `web` worker's configuration.** The reader looks a name up, and the `web` worker looks it up again when it connects. A name that changes its answer in between passes the reader's check; the `web` worker then pins the address it validated against its own list, which refuses private networks, and loopback only with that setting. It does not refuse the tailnet range: on a tailnet host, do not give `reader::read` to callers you would not let onto the tailnet.
3. **Keep the media container off those networks.** yt-dlp follows redirects by itself. Give the container a network that reaches the internet only, through `READER_CONTAINER_ARGS`. With Podman's `pasta`, where `eth0` is the interface of the host's default route:

   ```sh
   READER_CONTAINER_ARGS='["--network=pasta:--ipv4-only,--map-guest-addr,none,--outbound-if4,eth0","--no-hosts","--dns=1.1.1.1"]'
   ```

**Testing the guard.** The tests in `tests/` use documentation addresses (`203.0.113.0/24`, `2001:db8::/32`) and the first numbers of the reserved ranges, against stand-ins in the test process: nothing leaves the machine. To try it on a running engine, give `reader::read` a reserved address as the link: `http://127.0.0.1/`, `http://192.168.0.0/`. Do not use the host's own name or address with a public redirect or echo service to see a redirect refused: that service is handed the address. The redirect path is the same code the tests cover. <!-- check-public: allow reserved and documentation addresses, nobody's machine -->

YouTube and many video sites refuse datacenter addresses with a "sign in to confirm you're not a bot" page; such reads fail with `refused`. The reader passes no cookies and no account.

## Settings

Every setting can be changed while the worker runs, with `configuration::set` on the entry `signalbox-reader` (the container's name under Compose, such as `default-reader`).

| Setting | Default | For |
| --- | --- | --- |
| `waitSeconds` | 20 | How long `reader::read` waits before answering `working` |
| `maxChars` | 60000 | Characters one answer returns |
| `keepPageHours`, `keepMediaHours`, `keepPostHours` | 24, 8760, 1 | How long a read is kept, by kind; 0 keeps nothing |
| `useBrowser` | true | Open pages a plain request cannot read in the browser |
| `stealth` | false | Also try the browser worker's stealthy tier on a bot check |
| `minWords` | 120 | Fewer words than this from a plain request sends the page to the browser; fewer still after that, and the answer warns |
| `fetchTimeoutSeconds`, `browserTimeoutSeconds`, `browserSettleSeconds` | 30, 45, 3 | Time for a request, for a page to load, and for its scripts after that |
| `maxDownloadMb` | 40 | The largest page or file fetched. The `web` worker's `max_response_bytes` (5 MiB by default) applies too: raise both for large PDFs |
| `transcribe` | true | Put media without captions into words |
| `maxAudioMinutes`, `fineModelMinutes` | 120, 30 | The longest audio put into words; up to where the better model is used |
| `mediaTimeoutMinutes`, `mediaCpus`, `mediaMemoryGb` | 25, 8, 4 | Limits of one media container |
| `mediaSites` | `[]` | More host names whose links are video or audio |

## What it does not do

- **Search.** It reads a link. Search belongs to a search worker; none is on the iii registry yet.
- **Read text in pictures.** A scanned PDF fails with `no_text`; `document::ocr` can read one, at a model's price per page.
- **Get past sign-ins, captchas or paywalls.** It says `refused`, or returns what was shown with `paywalled: true`.
- **Click through consent walls.** A consent banner over a page is ignored by the extraction; a page that is only a consent wall fails with `refused`.
- **Profiles, searches and lists on X**, live streams, and playlists as a whole. Posts come from FxTwitter alone: when it is down, posts fail.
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
| `src/link.ts`, `src/guard.ts`, `src/fetch.ts` | Routing by the link alone; which addresses are refused; requests that check every redirect |
| `src/web.ts`, `src/extract.ts`, `src/files.ts` | Pages, article extraction, PDFs and office files |
| `src/media.ts`, `src/media-programs.ts`, `src/speech.ts`, `src/captions.ts`, `src/tools.ts` | Video and audio: the decisions, yt-dlp, speech to text, caption formats, the container |
| `src/post.ts` | Posts on X |
| `src/upstream.ts`, `src/upstream-contracts.ts` | The other workers' functions the reader calls |
| `src/settings.ts`, `src/host.ts`, `src/store.ts` | Settings; the host's environment; kept reads |
| `container/Containerfile` | The media tools' image |
