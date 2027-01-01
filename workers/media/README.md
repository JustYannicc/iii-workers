# media

Video and audio from a link, for any worker, agent or app on the engine: what it is, its captions, its speech put into words, and the file itself. It runs [yt-dlp](https://github.com/yt-dlp/yt-dlp), ffmpeg and [whisper.cpp](https://github.com/ggml-org/whisper.cpp) in a container, and puts files into iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage) worker.

`reader` calls `media::transcript` for every video and audio link it reads. Call this worker yourself when you want the video, not just its text: the timed segments, the file, the caption tracks.

## Install

```sh
iii call compose::add worker=media
```

Everything that opens a link needs Podman on the worker's host and an image built there first, and a strict transcript, which a reader that refuses private addresses (its default) asks for, a guard whose network is held to the internet: see [What it needs](#what-it-needs).

## Quickstart

```sh
iii call media::details link=https://www.youtube.com/watch?v=jNQXAC9IVRw
# { "status": "done", "details": { "title": "…", "author": "…", "duration_seconds": …, "kind": "video", "captions": { … }, … }, "cached": false, … }

iii call media::transcript link=https://www.youtube.com/watch?v=jNQXAC9IVRw
# { "status": "done", "segments": [ { "start": …, "end": …, "text": "…" }, … ], "source": "captions", "language": "en", "warnings": [], … }

iii call media::download link=https://www.youtube.com/watch?v=jNQXAC9IVRw what=audio
# { "status": "done", "file": { "bucket": "media", "key": "downloads/<job id>/<title>.<ext>" }, "content_type": "…", "bytes": …, "expires_at": "…", … }
```

A job that takes longer than `wait_seconds` answers `{ "status": "working", "stage": "…", … }`: call again with the same input for the result ([Long jobs](#long-jobs)).

## Configuration

Every setting can be changed while the worker runs, with `configuration::set` on the entry `media` (the container's name under Compose, such as `default-media`).

| Setting | Default | For |
| --- | --- | --- |
| `waitSeconds` | 20 | How long a call waits before answering `working`, when it does not say. Keep it under the callers' call timeout (30 seconds by default in iii) |
| `speech` | true | Put audio into words when there are no captions. Off, a link without them and every stored file fail with `no_captions` |
| `maxAudioMinutes`, `fineModelMinutes` | 120, 30 | The longest audio put into words; up to where the better model is used |
| `maxDownloadMb` | 4096 | The largest file downloaded, or stored file read |
| `timeoutMinutes`, `cpus`, `memoryGb` | 25, 8, 4 | Limits of one job and its container |
| `bucket` | `media` | The storage worker's bucket downloads go into; it must exist. After a change, downloads left in the old bucket are no longer deleted |
| `fileBuckets` | `["media"]` | The buckets `media::transcript` may read a file from |
| `keepTextHours`, `keepFileHours` | 8760, 24 | How long details, captions and transcripts are kept (0 keeps none; a stored file's transcript is never kept); how long downloads stay in storage (0 deletes them at the next hourly sweep) |

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `media::details` | `{ link, wait_seconds?, fresh? }` | `details`: title, author, length, kind, live, caption languages, thumbnail |
| `media::captions` | `{ link, language?, wait_seconds?, fresh? }` | `segments` of the captions, the `track` taken, `details`. Fails `no_captions` without any |
| `media::transcript` | `{ link or file, language?, wait_seconds?, fresh? }` | `segments`, `source` (`captions`, `automatic_captions` or `speech`), `model`, `language`, `warnings`, `notes`, `details` |
| `media::download` | `{ link, what: "video" \| "audio", max_height?, wait_seconds?, fresh? }` | `file: { bucket, key }`, `name`, `content_type`, `bytes`, `expires_at`, `details` |
| `media::status` | `{}` | `abilities`: what works on this engine now (`site`, `speech`, `strict`, `files`), and what is missing |
| `media::on-job` | raised, not called | Each stage of a job, and its end |

A `file` is an object in the storage worker, `{ bucket, key }`. A call with a field its function does not take is refused with the field's name, and no job starts. Segments are `{ start, end, text }` in seconds.

```sh
pnpm call media::details '{"link":"https://www.youtube.com/watch?v=jNQXAC9IVRw"}'
pnpm call media::transcript '{"link":"https://www.youtube.com/watch?v=jNQXAC9IVRw"}'
pnpm call media::download '{"link":"https://www.youtube.com/watch?v=jNQXAC9IVRw","what":"audio"}'
pnpm call storage::presignUrl '{"bucket":"media","key":"<file.key>","method":"GET","expires_in_seconds":3600}'
pnpm call media::status
```

## Long jobs

An hour of audio without captions takes minutes, and a call in iii times out after 30 seconds unless the caller says otherwise. So a job does not belong to the call that started it:

- Every function except `media::status` waits `wait_seconds` (the `waitSeconds` setting, 20 by default), then answers `status: "working"` with the `stage` it is in, the `steps` so far and, where it can tell, `expected_seconds`.
- The job keeps running. **Call again with the same input**: the call joins the job under way and returns the result when it is there. Nothing is started twice, however many callers ask. A caller that would rather block passes a larger `wait_seconds` and a call timeout above it.
- **Or observe `media::on-job`.** It is raised at every new stage (`status: "working"`) and once at the end (`done` or `failed`, with `reason` and `message`), with the job's `id`, `function` and `subject`. Then call again for the result. This is the convention of iii's own long work (`shell::on-job-finished`, `browser::on-chromium-install-progress`).

What makes the same job: the function, the video (every spelling of a YouTube link is one), and the inputs that change the result (`language`, `what`, `max_height`). A finished result is kept on the worker's disk for `keepTextHours`, so asking again is free and `cached` says so. A download is kept for as long as its file is in storage. `fresh: true` does it again; a job that ended within the last minute is fresh enough, so polling with `fresh` does not restart the job being waited for.

Jobs under way live in the worker's memory: a restart cuts them, and the next call starts over. A caller waiting at that moment gets `MediaFailed` with reason `failed` saying so, or `CallFailed` when the worker went first.

## Files

A video does not fit in an answer: iii's messages stop at 64 MiB, and an hour of video is gigabytes. `media::download` puts the file into the storage worker's bucket named by the `bucket` setting (`media` by default), under `downloads/<job id>/<title>.<ext>`, with a signed PUT that streams it from this worker's disk. The answer says where it is. A caller then gets it:

- **As a link** with `storage::presignUrl` (`method: "GET"`). On a local bucket the link answers `Range`, so a player can seek; it is reachable from other hosts when the storage worker's `public_url` is. A local bucket signs with a key the storage worker makes at each start, so **a signed link stops working when the storage worker restarts** (it answers 401): ask `storage::presignUrl` again for a new one. Keep the `file` (`bucket`, `key`), not the link.
- **In pieces** through the engine, with `storage::getObject` and `{ offset, length }` up to 10 MiB each, from any host.

Downloads are deleted `keepFileHours` after they were made (24 by default), by an hourly sweep of `downloads/` only. Anything else in the bucket is left alone. A sweep that cannot list or delete says so in the worker's log once when it starts failing, again when the failure changes, and once when it works again; one file it cannot delete does not keep the others from going. The sweep of kept results does the same. `media::transcript` with a `file` reads an object from the buckets of the `fileBuckets` setting (`media` by default), up to `maxDownloadMb`; a file elsewhere fails with `refused`, so an agent allowed to ask for transcripts cannot read every recording in storage.

Video is fetched as MP4 where the site offers it, so most of it is merged without being encoded again; `max_height` picks the largest picture up to that height. Audio is taken as the site serves it, M4A where it can. Formats the site says are larger than `maxDownloadMb` are passed over for smaller ones; a stream whose size the site does not say is measured once it is down and refused if larger. Only a whole file is handed out: if a part was too large, the job fails with `too_large`, never with the other part alone.

## Offline clips and timed text

The Node entry `media/clip` works in memory, without an engine, storage calls or transcription. A client with a recording or a playback buffer can keep a playable clip independently of the download cache.

```ts
import { Effect } from "effect";
import { cutClip, playClip, restoreClip } from "media/clip";

// The buffer begins 12 seconds into the recording. expectedSha256 names the whole buffer.
const source = { source_id: item.id, sha256: expectedSha256, origin_ms: 12000 };
const clip = Effect.runSync(
  cutClip(buffer, {
    source,
    context: { start_ms: 12100, end_ms: 12900 },
    selection: { start_ms: 12250, end_ms: 12750 },
  })
);
const restored = Effect.runSync(
  restoreClip(clip.id, JSON.stringify(clip.manifest), clip.audio)
);
const selected = Effect.runSync(playClip(restored));
```

- Use a stable item id and the lowercase SHA-256 of the exact input bytes. A feed GUID or enclosure URL alone cannot identify an edit. Use `origin_ms: 0` for a whole recording. A buffer needs its own digest and a known start on the recording clock.
- All ranges include the start and exclude the end, in integer milliseconds at normal playback speed. Cutting accepts mono or stereo 16-bit PCM WAV at 8–192 kHz. Each boundary selects the first frame at or after it. `clip.audio` contains the full saved context as WAV without the source metadata. `selected.audio` contains just the selection. Keep the context private when sharing a selection.
- Persist the WAV and manifest together outside the download cache. Retain the expected `id` separately to check both on restore. A manifest alone fails with `missing_audio`. The id checks consistency with a previously kept result. Whoever supplies the source id, origin and track is responsible for establishing their provenance.
- `editClip(clip, range)` returns a new selection within the context, leaving the old clip intact. To edit by text, pass `{ first_cue, last_cue }` instead. These are inclusive, zero-based indexes into the kept track, also returned with the playback cues. Widening past the saved context requires the original bytes.

Supply a matched `track` when cutting or use `attachTimedText(clip, track)` later. For any recording format, `timedTextFor(bytes, source, range, track)` checks the byte digest and projects text onto the requested interval without decoding the media or checking its duration. A track has the same `source`, a `kind` of `captions`, `automatic_captions` or `speech`, `precision` of `word` or `segment`, and ordered, non-overlapping `cues` of `{ range, text }`. Use `segmentTrack(source, kind, segments)` for media segments in seconds relative to the input. The adapter skips segments with no duration at millisecond precision, including a final caption without an end time. Only use captions already matched to those bytes. A URL match cannot establish that.

Cue times use the recording clock unless the track includes `corrections`, an ordered list of `{ track, recording }` range pairs. Each pair scales one continuous interval to correct drift. Gaps in the track clock remove cut material. A correction that cuts through a cue or rounds its duration to zero fails the track with `invalid_timing`. The manifest retains the original and corrected times of overlapping cues. Playback times start at zero, and a clipped cue retains its whole text with `partial: true`. Missing text returns `voice_required`. No audio leaves the process.

## Words

`media::transcript` takes a written caption track first: the language asked for, then the language spoken, then English. Without one, it takes the site's automatic captions in the language spoken. Without those, the audio is put into words by OpenAI's Whisper models through whisper.cpp, on this host: the better `small` model up to `fineModelMinutes`, the faster `base` beyond. The model is told the `language` asked for when it knows it, and finds the language out by itself otherwise. Silero's voice detector keeps music and silence out. `source` says where the words came from, and `warnings` says what limits trust in them, in this worker's own words, as `notes` do: a caption track is named there only by a language code, and what yt-dlp or a site said is left out, also for a transcript kept from before (`steps` keeps each step's own note, for whoever looks into a job). `media::captions` is the same without the speech model.

**Why not iii's `voice` worker.** `voice::transcribe` runs whisper.cpp too, and it fits dictation and short clips. It does not fit an hour of audio from a link: one call with a 300-second limit that includes its queue, no progress, WAV only, and the audio either as base64 up to 10 MiB or as a path on the `voice` worker's own host, up to 256 MiB. `router::transcribe` takes base64 alone and is served by paid providers. Here the speech model sits beside ffmpeg in the same container, so the audio never moves.

## When it cannot

A job that fails does so with `MediaFailed`: a `reason` to branch on, a `message` in plain words, the `steps` up to there and the `subject` asked about. For a video that could be found and not had, the message names it: its title, who made it, how long it is.

| `reason` | Means |
| --- | --- |
| `not_a_link` | The input is not an http(s) address, or `media::transcript` got both a link and a file, or neither. |
| `blocked_address` | The link points at this worker's host, a private network or a tailnet address. |
| `not_media` | yt-dlp knows no video or audio at this link. The reader then reads it as a page. |
| `not_found` | The site says it is gone, the name does not exist, or the stored file is not there. |
| `refused` | A sign-in, a bot check, an age check, a private video, a rate limit; or a stored file outside `fileBuckets`. |
| `no_captions` | It has no captions (`media::captions`), or none and the `speech` setting is off (`media::transcript`). |
| `no_text` | It is live or has not started, or no speech was found in it. |
| `too_large` | Longer than `maxAudioMinutes` to put into words, or larger than `maxDownloadMb`. |
| `timeout` | It was not done within `timeoutMinutes`. |
| `unavailable` | The container program, the image or the storage worker is missing, `web::fetch` did not answer a redirect check, `MEDIA_CONTAINER_ARGS` holds an argument no job starts with, the host's guard did not answer with its refusal, or a strict transcript was asked for where the guard's network is not held to the internet; `media::status` says which. |
| `failed` | Anything else, the site's own errors among them. |

A failure is remembered, so callers that ask again get it at once: for a minute when it may pass (`timeout`, `failed`, `unavailable`), for ten when it will not. `fresh: true` tries again.

## What it needs

| For | It needs | Without it |
| --- | --- | --- |
| Everything that opens a link | Podman on this worker's host, and the image below | Fails with `unavailable` |
| Everything that opens a link | iii's `web` worker: each redirect is asked for with a HEAD request through `web::fetch`, which must refuse this host's own addresses (`allow_loopback: false` in web's settings; stock web allows loopback by default) | Fails with `unavailable` without web; while web fetches this host, `media::status` reports `site` not ready |
| `media::transcript` with `strict: true`, which the reader asks for | A guard held to the internet through `MEDIA_CONTAINER_ARGS` or a host guard through `MEDIA_GUARD_SOCKET_DIR` ([Network](#network)) | Fails with `unavailable` |
| `media::download`, `media::transcript` with `file` | iii's `storage` worker with the bucket of the `bucket` setting, and its HTTP listener for signed links reachable from this host | Fails with `unavailable` |
| Settings | `configuration::*` (part of the engine) | The worker runs on the defaults until it can read them |

### The image

yt-dlp, ffmpeg and whisper.cpp run in a container, never on the host: they parse whatever a link serves. The worker starts a tools container with rootless [Podman](https://podman.io) (`podman run`) for each job. It has no network. A link job also starts a guard container unless the host already runs a guard ([Network](#network)). The worker runs programs with `podman exec` and moves files in or out with `podman cp`. It drops all capabilities, sets a lifetime on each container and removes the containers after the job. Only a host guard needs a host folder mounted. Build the image once on the worker's host from its [Containerfile](https://github.com/JustYannicc/iii-workers/blob/main/workers/media/container/Containerfile), which the worker ships with in its bundle's `container/` folder, beside its `dist/`:

```sh
podman build -t media:1 <the installed worker's folder>/container
```

The installed worker's folder is where iii unpacked its bundle; its `package.json` names the version, so an older install left beside a newer one is told apart. From a clone of this repository it is `podman build -t media:1 workers/media/container`. When the image is missing, `media::status` says so and gives the command.

A host that built the image under its earlier name, `signalbox-media:1`, keeps it without a rebuild: `podman tag localhost/signalbox-media:1 localhost/media:1`, or set `MEDIA_IMAGE=localhost/signalbox-media:1`.

It pins every download by checksum and is about 1.4 GB, most of it the two speech models. YouTube breaks old yt-dlp versions within weeks: when videos start failing, raise `YT_DLP_VERSION` and its checksum and build again. The command line is Podman's; Docker lacks some of the flags used (`--timeout`, `--http-proxy`) and is not supported.

The host needs an x86-64 processor with AVX2 for the speech model. Putting audio into words uses `cpus` cores: about ten seconds per minute of audio with `small` and four with `base`, on eight.

Because of that container, the worker runs as a process on its host, not inside iii's own virtual machine for bundles. Under Compose, say so:

```yaml
media:
  worker: package://media
  version: "0.0.1"
  scripts:
    run: node dist/index.js
  environment:
    MEDIA_CONTAINER_COMMAND: /usr/bin/podman
```

### The worker's host

What belongs to the machine and not to how the worker works comes from its environment, read once at start. These are not settings on purpose: a setting can be changed by anyone who may call `configuration::set`, and these decide what runs on the host.

| Variable | Default | For |
| --- | --- | --- |
| `MEDIA_CONTAINER_COMMAND` | `podman` | The container program, or the path to it |
| `MEDIA_CONTAINER_ARGS` | `[]` | The network of each job's guard container, as a JSON array of `podman run` arguments. Ignored when `MEDIA_GUARD_SOCKET_DIR` is set |
| `MEDIA_GUARD_SOCKET_DIR` | empty | Absolute path of the host folder containing `proxy.sock`. Uses the guard already listening there for all link jobs. See [Network](#network) for permissions and isolation |
| `MEDIA_IMAGE` | `localhost/media:1` | The image |
| `MEDIA_DATA_DIR` | `data/media` | Kept results, and files on their way into or out of a container |
| `MEDIA_CONCURRENCY` | `2` | How many jobs can run at once; the rest wait their turn |
| `MEDIA_ALLOW_PRIVATE_ADDRESSES` | `false` | Incompatible with a host guard when true. Let the worker's own check pass links to the host, private networks and tailnet addresses. Each redirect is still asked through `web::fetch`, which always refuses private networks and the tailnet range, and this host unless its `allow_loopback` is on (which this README says to turn off), so such links still fail there |

### Network

Every function opens whatever address it is given, from this worker's host. Three things keep a caller from using it to reach what only that host can reach:

1. **The worker checks the link's address, and follows its redirects one at a time checking each, before anything is opened** (the `address-guard` package, shared with `reader`); each redirect is asked for with a HEAD request through `web::fetch`, which connects to the address its own guard checked (with `allow_loopback: false`, which stock web does not have by default), so the worker opens no connection to a link itself, and an address web refuses fails with `blocked_address`; the tools are then given the link as it was, since a site may answer a HEAD with a consent or sign-in page they get past; the redirects are checked, not followed for them. An address that is not public fails with `blocked_address`, and `media::transcript` with `strict: true` refuses it even where `MEDIA_ALLOW_PRIVATE_ADDRESSES` is on (the reader asks strictly): the host itself, a private network, the carrier-grade range tailnets use (100.64.0.0/10), and every IPv6 form of those. <!-- check-public: allow the carrier-grade NAT range as a whole, which names no machine -->
2. **The tools can reach sites only through the guard.** The tools' container has no network (`--network=none`) except its own loopback. A forwarder on `127.0.0.1:3128` passes each connection to `/run/guard/proxy.sock`. Every program gets this proxy in its environment, with `no_proxy` emptied. yt-dlp also gets `--proxy` and `--downloader native`. Programs that ignore the proxy and protocols other than HTTP(S) reach nothing. The tools resolve no names themselves. A stored file is copied in and gets no guard, mount or forwarder.

   The guard resolves each name once, refuses the connection when any address is not public (address-guard's rules, a test holds the copy to them), and connects to the address it checked, never resolving again: a redirect served to GET alone, or a name that answers otherwise the second time, ends there with `403 Blocked Address`, which the job reports as `blocked_address`. Its refusals name the host asked for, never the address it resolved to. A job may reach private addresses through it only where the worker's own check lets it (`MEDIA_ALLOW_PRIVATE_ADDRESSES`, a setting of the host, and not `strict`), never because a caller asked. Every container is started with `--http-proxy=false`, so none of the worker's own proxy settings come in, and ffmpeg's decode of a downloaded file opens local files only (`-protocol_whitelist file`). If the guard or the forwarder does not start, the job fails with `unavailable` and no tool runs; if it stops answering during the job, the tool that failed under it is asked about it (`container/guard/probe.ts`) and the job fails with `unavailable` saying so, not as the site's failure. One connection's failure, such as a site that resets mid-answer, ends that connection and not the guard.

3. **Keep the guard's network separate.** Choose one of the following ways to run the guard. The tools always use the same forwarder and wait for it before running. After each job the worker removes its tools container, then its guard container if it started one. A timeout removes each running container even if the worker dies. A note in `containers/` under `MEDIA_DATA_DIR` records what to remove at the next start if cleanup did not finish, including containers created but never started.

#### A guard on the host

Set `MEDIA_GUARD_SOCKET_DIR` to the absolute path of a dedicated folder containing only `proxy.sock`. The worker starts only the tools container and mounts that folder read-only at `/run/guard`. A replacement socket in the same folder becomes visible to running jobs. The worker ignores `MEDIA_CONTAINER_ARGS` and refuses to start with `MEDIA_ALLOW_PRIVATE_ADDRESSES=true`.

The host must isolate the guard's network so it reaches the internet and cannot reach the host itself, its private networks or a tailnet. This is required even when callers omit `strict`. The worker accepts this setup for `strict: true`. It cannot inspect that network. Before a link job starts, again after waiting for a slot, and on `media::status`, it asks the socket for `http://127.0.0.1:9/`. Only `403 Blocked Address` within two seconds passes. This checks the guard's refusal, not the host's routing. A missing or wrong answer makes links unavailable. Stored files need no socket.

Only the worker and its tools should be able to connect. With rootless Podman the unprivileged tools user maps to a different host user ID from the worker. Use an outer folder only the worker's user can enter (for example, mode `0700`). Inside it put a folder everyone can read and traverse (`0755`) with a socket everyone can connect to (`0666`). Set `MEDIA_GUARD_SOCKET_DIR` to that inner folder. Keep it and the socket under the service manager's control so clients cannot replace the socket. Mount only the inner folder.

Have a service manager open the listening Unix socket with those permissions and pass it as descriptor 3. From the installed worker's folder, run the guard on its isolated network with Node alone:

```sh
node container/guard/serve.ts --socket-fd 3 --connections 64
```

The manager keeps the socket open across guard restarts. If supplied, `LISTEN_FDS` must be `1` and `LISTEN_PID` must identify this process. An optional `--ready <file>` announces that the guard has started. The connection limit defaults to 64 across all jobs.

To start it by hand on the isolated network, give the guard permission to create the socket in the dedicated folder and use a separate ready file. The outer folder must already restrict access. Set the socket permissions at creation with the process umask.

```sh
umask 0111
node container/guard/serve.ts --socket "$MEDIA_GUARD_SOCKET_DIR/proxy.sock" --ready "$READY_FILE"
```

Stop the previous guard first. This form replaces a stale socket at startup.

#### A guard container per link job

With `MEDIA_GUARD_SOCKET_DIR` empty or unset, the worker copies the guard into a container of the job's own. Only that container has a network. The tools mount its anonymous socket volume with `--volumes-from`. The guard outlives the tools by at least 90 seconds if the worker dies. Removing the guard also removes the volume.

The guard refuses what is not public, and its container's network is where its connections leave from: give it as little as it needs, through `MEDIA_CONTAINER_ARGS`, which is the guard's network now (the tools' container takes nothing from it). With Podman's `pasta` bound to the interface of the host's default route (`eth0` below), the guard's container reaches the internet and the machines on that interface's own network (whether this host's own address on it answers has not been tried), but not this host's loopback, its other interfaces or a tailnet:

```sh
MEDIA_CONTAINER_ARGS='["--network=pasta:--ipv4-only,--map-guest-addr,none,--outbound-if4,eth0","--no-hosts","--dns=1.1.1.1"]'
```

**`media::transcript` with `strict: true`, for a link or a file, starts no job where the guard's network is not one the worker recognises as held to the internet**, and fails with `unavailable` naming `MEDIA_CONTAINER_ARGS`; `media::status` says so in its `strict` ability. A reader that refuses private addresses (its default) asks strictly for every video and audio it reads, so on a default install (`MEDIA_CONTAINER_ARGS` empty) it reads none of them: a video or audio link, or any link on a site the reader takes for one, fails with `unavailable` (through `web::fetch`, the reader answers with a short note naming `media::transcript` and this reason), a page that turns out to hold a video comes back as its own text, or fails with `unavailable` when it has none, and `reader::status` says why.

Recognised: `--network=none` anywhere, and on Linux `pasta`, with only these options: bound to the outbound interface (`--outbound-if4`, and `--ipv4-only`, `-4` or `--outbound-if6`), that interface the default route's (read from `/proc/net/route` at every check; without that table, as on a Mac whose podman runs in a VM, or with no default route in it, pasta is not held) and not named like a loopback, tunnel or bridge interface (`lo`, `tailscale…`, `wg…`, `docker…`, `br-…` and the like); the host's address not mapped into the container (`--map-guest-addr,none`); `--no-map-gw`; and `--map-host-loopback`, `-T`/`--tcp-ns`, `-U`/`--udp-ns`, `-t`/`--tcp-ports`, `-u`/`--udp-ports` only as `none`. Any other pasta option, or one written `--name=value`, is not recognised. The network is given once, as `--network=…` or `--net=…`, and beside it `MEDIA_CONTAINER_ARGS` may hold only `--no-hosts`, `--dns=…` and `--http-proxy=false`. The worker reads nothing but `MEDIA_CONTAINER_ARGS`: Podman's own `containers.conf` must not loosen it (`pasta_options` such as `--map-gw` or `-T auto`). The worker always starts both containers with `--http-proxy=false`, so a proxy set in its own environment (`HTTP_PROXY`, `no_proxy` and the like) stays out. Bound to that interface, the guard's container cannot reach a tailnet or another container; other machines on that interface's own network are the host firewall's to close, and the guard refuses them unless the host allows private addresses. Without `strict`, every function runs on any network the guard may have.

**What `MEDIA_CONTAINER_ARGS` may hold, strict or not.** It used to go to the tools' container; it now goes to the guard's, and every argument keeps its meaning or stops every job with `unavailable` and a sentence naming it (`media::status` says the same in its `site` ability): a network (`--network=…` or `--net=…`, once) is the guard's, so its connections leave by it, `none` among them (then nothing is reached); `--no-hosts`, `--dns=…` and `--http-proxy=false` go with it. `--network=host`, `--network=container:…`, `--network=ns:…` (and the same followed by `:` or `,` and more) and `--pod…` would share a network with this host, another container or a pod, and are refused; so is every other argument (a volume, a host entry, a capability, a flag written as two words), since it would have changed the tools' container, which now has no network and takes nothing from here. Empty (the default), or `--network=` with nothing after it, the guard gets Podman's default network. These refusals read `MEDIA_CONTAINER_ARGS` alone: Podman's own `containers.conf` decides that default, so its `[containers] netns` must not be `host` (nor `pasta_options` loosen pasta, above). And without `strict`, a pasta option the worker does not recognise is let through to the guard's container as given (`--pcap,<file>` writes what passes to a file of the host's): only the operator sets these.

The storage worker's signed links are opened by the worker itself, not by the container, and they come from the storage worker, never from a caller.

YouTube and many video sites refuse datacenter addresses with a "sign in to confirm you're not a bot" page; such jobs fail with `refused`. The worker passes no cookies and no account.

## Observability

- **Every call** is one wide event (`action: "media::transcript"` and so on): what was asked and answered, with `media.id`, `media.subject` (a link as its host and a short hash, a stored file as a hash: never the whole address or file name), `media.status`, `media.cached`, `media.started`.
- **Every job actually done** is one more (`action: "media.job"`), in the trace of the call that started it: each step with its time and what it gave, and how the job ended. A job that outlives its caller ends there.
- **`media::on-job`** carries each stage and the end to observers, and each raise is a wide event of its own.

```sh
pnpm call media::transcript '{"link":"https://www.youtube.com/watch?v=jNQXAC9IVRw"}'   # prints the trace id
pnpm call engine::logs::list '{"trace_id":"<trace id>"}'                                # the call and the job
```

## Run

```sh
pnpm --filter media dev      # against the engine in III_URL
pnpm --filter media test
```

## Source

Job tracking and Podman sessions use [container-job](https://github.com/JustYannicc/iii-workers/tree/main/packages/container-job). The worker supplies the media commands, chooses what to keep and raises `media::on-job`.

| File | For |
| --- | --- |
| `src/contracts.ts` | The functions' contracts, which callers import |
| `src/handlers.ts`, `src/jobs.ts`, `src/kept.ts` | The handlers; jobs that outlive their call; kept results |
| `src/work.ts` | What each job does, and what it says when it cannot |
| `src/programs.ts`, `src/speech.ts`, `src/captions.ts`, `src/tools.ts` | yt-dlp, speech to text, caption formats, the container |
| `src/storage.ts` | Files into and out of iii's storage worker, and the sweep |
| `src/status.ts`, `src/settings.ts`, `src/host.ts` | `media::status` and `media::on-job`; settings; the host's environment |
| `container/Containerfile` | The image |
