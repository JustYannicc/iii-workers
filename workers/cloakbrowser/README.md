# cloakbrowser

Supplies [CloakBrowser](https://github.com/CloakHQ/cloakbrowser), CloakHQ's patched Chromium, to iii's [`browser`](https://github.com/iii-hq/workers/tree/main/browser) worker as its Chromium provider. With the browser's `chromium_provider` naming this worker, each launch of the browser's shared Chromium gets CloakHQ's latest build whose archive hash CloakHQ's signed manifest vouches for, the licence key for its download and launch, the installation's fixed device seed, and no `--enable-automation`. Agents keep using `browser::*` as before; this worker decides which Chromium runs behind it.

CloakBrowser's binary is proprietary (CloakHQ's binary licence). This worker never ships it: the browser downloads it from CloakHQ with your own licence key.

## Install

```sh
iii call compose::add worker=cloakbrowser
```

It needs `cron`, `secrets`, `state`, a CloakBrowser licence key (from [cloakbrowser.dev](https://cloakbrowser.dev)), and a `browser` worker with the `chromium_provider` setting. That setting is an upstream change no `browser` release carries yet ([upstream](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md)): until one does, run a `browser` built from it, since any other ignores this worker. The worker hands out CloakHQ's Linux builds (x86_64 and aarch64); a browser on another platform keeps its own Chromium.

The worker registers a **CloakBrowser** row with connect's Connections page. It reads the key as the secret `CLOAKBROWSER_LICENSE_KEY`, which connect writes with this worker as its reader once whoever runs the engine has allowed it, one of two ways:

- **Declared** (simplest): add [`connect-entry.json`](https://github.com/JustYannicc/iii-workers/blob/main/workers/cloakbrowser/connect-entry.json) to the services of connect's `CONNECT_DESCRIPTIONS_FILE`. The pasted key goes straight to that secret, held to CloakHQ's key shape (`cb_`, then letters, digits, `-` and `_`). Connect keeps the declaration and refuses this worker's own registration, which the worker's log says once at each start. A key already kept under that name, by a script or by hand, is connected by itself, with no paste (`takes_kept`).
- **Delivered**: with no declaration, connect hands the key over by its delivery rules: list the worker in `CONNECT_DELIVER_TO` (`{"cloakbrowser": ["cloakbrowser"]}`), and a login in `CONNECT_ALLOW_LOGINS` allows it on connect's delivery page.

The row says **Connected** once the browser has launched CloakBrowser with the key, from that launch on: CloakBrowser checks the key with CloakHQ at every launch, and connect asks the browser how the last one went. A launch that ended with 77 (invalid, expired or missing) asks for a new key. A launch that failed for another reason shows as an error that CloakBrowser didn't start, until one works, and one that went without it because its build was still downloading says so.

## Quickstart

1. Whoever runs the engine allows the key to reach this worker (one of the two ways above).
2. Paste the licence key on the Connections page (CloakBrowser).
3. Check the worker:

   ```sh
   iii call cloakbrowser::status fresh=true
   # { "reason": "ok", "key": true, "seed": false, "platform": "linux-x64",
   #   "current": { "version": "159.0.8154.58.1", "sha256": "…", "verified_at": "…" }, … }
   ```

   `seed` turns true at the first launch, when the device seed is made.

4. Point the browser at it, in its settings entry (`browser`, or `<namespace>-browser` under Compose):

   ```yaml
   chromium_provider:
     worker: cloakbrowser
   ```

The next launch of the browser's shared Chromium (the first tab after every tab went to sleep, or a restart of the browser worker) runs CloakBrowser. `iii call browser::chromium::status` says so under `provider` (`state: launched`), or why the browser launched its own Chromium instead.

## Configuration

Entry `default-cloakbrowser` in the default Compose namespace (`cloakbrowser` when started directly). A change applies on the next launch, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `license_key` | `secret://CLOAKBROWSER_LICENSE_KEY` | The secret holding the licence key, which the Connections row writes. The key is read with the whitespace around it trimmed |
| `check_every_minutes` | `60` | How often CloakHQ is asked for its latest build (5 to 10080), by a launch and, at most hourly, by the look described under [A browser that stays open](#a-browser-that-stays-open), each by its own time. Between checks, and whenever a check fails, the browser gets the build accepted last, and a failed check waits out the interval too. With no build accepted yet, each launch asks again |
| `fingerprint_platform` | `windows` | The operating system CloakBrowser presents to sites: `windows`, `macos` or `linux` |

What decides which program the browser runs is the machine's, never a setting any caller of `configuration::set` could change:

| Environment | What it is |
| --- | --- |
| `CLOAKBROWSER_VERSION` | A version to stay on, such as `159.0.8154.58.1`; unset follows CloakHQ's latest build |
| `CLOAKBROWSER_ORIGIN` | Where builds come from, `https://cloakbrowser.dev` unless set: for a mirror (https, or http on loopback). The browser then downloads from the mirror, sending it the licence key as a bearer token |
| `CLOAKBROWSER_SIGNING_KEY` | The Ed25519 key that mirror signs its manifests with, base64 of the raw 32 bytes. Unset, CloakHQ's own key is the only one accepted |
| `CLOAKBROWSER_SEED_FILE` | A file holding the device seed of a CloakBrowser that ran here before this worker (five digits, 10000 to 99999), so sites go on seeing the same device. Taken once, while the worker has none; from then on it hands out no build while the two differ |
| `CLOAKBROWSER_BROWSER_WORKER` | The name the browser worker runs under, `browser` unless set: the only worker handed the key |

A blank value counts as unset; one that is not what it should be stops the worker at start, saying which. The settings form shows which of them the server set, never their values.

The worker sets `III_DISABLE_TRACE_PAYLOADS=1` for its own process, whatever the environment says, so the SDK never copies the key into the engine's traces.

## How a build is accepted

The worker asks CloakHQ which build is the latest for the browser's platform (`GET /api/download/version` with `X-Platform`), then reads that version's `SHA256SUMS` and `SHA256SUMS.sig` from `/releases/pro/chromium-v<version>/`. Neither request carries the key. The three together get six seconds at most, and the whole answer eight, inside the browser's own ten-second wait (its `timeout_ms`); the engine and secrets calls before them are bounded too. Before all that the worker waits for the engine to say who calls, the first time a connection does; should that take so long that the browser stops waiting, it launches its own Chromium. When a check runs out of time, the build accepted before is handed. It hands the build to the browser only when all three hold:

1. `SHA256SUMS` verifies against `SHA256SUMS.sig` with CloakHQ's pinned Ed25519 key (`MKFKwIhUcKWq5xTuNA0Ovg99njcDEcEJvmWYYhApvaU=`, as CloakHQ's own wrapper pins it);
2. its first line is `version=<the version asked>`, so an older signed manifest cannot stand in for the version asked;
3. it names exactly one archive for the platform, whose SHA-256 the browser then holds the download to.

While following the latest, a version older than the one accepted before is refused (`version_rollback`), so CloakHQ's server cannot move the browser back to an older signed build. A pinned version is checked the same way, and a newly pinned version that cannot be checked is not swapped for another build (unless it is the one already handed).

The browser downloads the archive from CloakHQ with the key as a bearer token, keeps it only when it hashes to that SHA-256, and unpacks it into its own cache by one rename, keeping the current and previous builds and never removing one a process still runs. The build's id carries the start of its hash, so a rebuild under the same version number gets a folder of its own. The worker keeps the last two builds it accepted per platform in its `state` scope, so a failed check or a restart hands the build accepted before rather than nothing.

CloakBrowser checks the key with CloakHQ at every launch, and exits with a status when it won't run: 77 when the key is invalid, expired or missing, 76 when the plan's sessions are all in use, 78 when it can't reach CloakHQ, 79 for a `--license-route` that isn't valid or a `~/.cloakbrowser` it can't write to. Only 77 is about the key. The browser then launches its own Chromium and reports `launch_failed` with that exit status under `provider` in `browser::chromium::status`.

## A build that does not start

The browser takes each new build by itself, so the worker also finds the way back by itself. After handing out a build it asks the browser every two minutes how that launch went (`browser::chromium::status`), until it knows. A build that started is the one to go back to. One that did not start is held back for a day: the next launch gets the last build that did, and then the new one is tried once more. Another build from CloakHQ is tried at once. `cloakbrowser::status` names the one held back as `held_back`.

Exit statuses 76 to 79 say nothing of the build and hold nothing back, and neither does a download that is still running. A version set in `CLOAKBROWSER_VERSION` is never swapped for another. A build that starts and then fails on a page is not noticed: set `CLOAKBROWSER_VERSION` to go back from one.

## A browser that stays open

The browser takes a new build only as it starts: at the first tab after its last one went to sleep, or after a restart. So one whose tabs stay in use goes on with an old build. While a newer one is out, the hourly look asks the browser to start anew (`browser::chromium::renew`), which it does only while nobody uses it. A browser without that function goes on until its last tab sleeps. Once an hour, or at most once per `check_every_minutes` where that is longer, this worker looks which build CloakHQ offers for the platforms the browser has started on (a job of iii's `cron` worker), and keeps in its `state` scope when it first saw each version. The **CloakBrowser** row on Connections then says which version the browser last started, and which one is out once a newer one than that has been out for more than a day. A further release does not begin that day again. A rebuild under the same version number is taken at the next start too, but not said there.

## Notices

Three things don't come right by themselves, and the person gets a notice on their device, through the [`notify`](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) worker where that one hands notices to a device:

- **The browser is still in use on an old build a week after a newer one came out.** Said again once a week while it lasts.
- **A new build doesn't start.** Said once for each build. It doesn't count as a newer one the browser should restart for.
- **For a week nobody could say which build runs, or which one is the newest.** Said once.

A notice names versions, never a page, an address or a tab's title. It is taken back once it is over. Without such a device nothing is sent.

## The device seed

CloakBrowser derives the device it presents (GPU, screen, fonts) from `--fingerprint=<seed>`. The worker makes one seed (10000 to 99999) the first time the browser asks, keeps it in its `state` scope, and hands the same one at every launch, so sites that remember a device see the same one after every restart. A new seed at each launch would present a new device each time. With `CLOAKBROWSER_SEED_FILE` it starts from the seed the machine had before, and `cloakbrowser::status` says `seed_differs` while the one kept is another. It never changes either by itself. Meanwhile the browser launches its own Chromium, which sites may see as another device too. The way out is yours: to keep the device of the file, delete the record `seed` in the `state` scope `cloakbrowser` and the next launch takes the file's; to keep the worker's, unset `CLOAKBROWSER_SEED_FILE`. Run one copy of the worker: two copies starting at the same moment could each make one.

## Functions

| Function | Does | Answers |
| --- | --- | --- |
| `cloakbrowser::browser::launch` | The browser's Chromium provider: the build, `--fingerprint=<seed> --fingerprint-platform=<platform>`, `enable-automation` left out, and `CLOAKBROWSER_LICENSE_KEY` in the launch's environment. Answers only the browser worker (by the engine's name for the caller and its connection, in this worker's namespace); internal, and nobody may observe it | `{ build, args, env }`, a failed call (`caller_unanswered`) while the engine does not say who calls, or `{ error: { code, message } }` with `not_configured` (no key, or not a CloakBrowser key), `unsupported_platform`, `unavailable` (no build could be checked, or the engine, `state` or `secrets` did not answer in time) or `refused` (another caller) |
| `cloakbrowser::browser::version` | Which version a build is (`{ build }`, the id `browser::launch` gave it), and the newer one that is out. For the Connections page; internal, and it asks nobody | `{ version?, newer?: { version, since } }`, both left out for a build of another make |
| `cloakbrowser::status` | Whether it can supply CloakBrowser now; `fresh: true` checks with CloakHQ past the interval, at most once a minute (a call within it gets what that check found). It keeps nothing: `current` is the build the browser is handed, `found` the build a check in the last minute accepted when that is another one (the first launch after the interval takes what CloakHQ offers then). Between checks, `reason` is what the last kept check ran into | `{ reason, key, seed, platform, current?, found?, previous?, checked_at? }`, `reason` one of `ok`, `key_missing`, `key_malformed`, `key_unreadable`, `unreachable`, `signature_invalid`, `version_mismatch`, `archive_missing`, `version_rollback`, `state_unavailable`, `seed_differs`. Never the key |

## The licence's one session

A CloakBrowser licence counts concurrent browser processes. The browser's shared interactive Chromium is one process however many tabs it has, so it counts once. The browser's Scrapling tiers (`browser::fetch` with a browser, `browser::crawl`) launch Chromium of their own and never ask this worker.

## Permissions

Agents may call `cloakbrowser::status` and `cloakbrowser::browser::version`, which hand out no key. `cloakbrowser::browser::launch` hands out the key and is denied to agents; it refuses every caller but the browser anyway. `cloakbrowser::on-config-change` only re-reads the settings, and the hourly look is `cron`'s to run.

## Observability

Each launch adds `launch.outcome`, the platform, the version handed and any check problem to the wide event; status adds its reason, and the hourly look, under `look.<platform>`, the version on offer or why it has none. None of them ever records the key or the secrets worker's message.
