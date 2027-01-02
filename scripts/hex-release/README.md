# Check a Hex release

Every hour `.github/workflows/hex-release.yml` looks for a new stable release of
[Hex](https://github.com/anomalyco/hex), a dictation app for the Mac. Once one is
three days old it's tried on GitHub's Macs and compared with the last version that
was cleared. Nothing is published or installed outside the runner.

## What a run says

The last job leaves one artifact. Its name is the answer, so anybody can look it up
without signing in:

| Name | Means |
| --- | --- |
| `hex-cleared-<version>-<sha256 of the archive>` | every test is green, and nothing changed where it matters, or somebody has looked at it |
| `hex-waits-…` | every test is green, and something changed in how Hex puts text in, asks for permissions or writes its log, or in the app's rights, helpers or addresses |
| `hex-failed-…` | a test is red |

Believe a name only if the run it belongs to

- is of this repository itself, not of a fork: `head_repository.id` equals `repository.id`
- is of this file: `path` is `.github/workflows/hex-release.yml`, whatever its title says
- was started by the schedule or by hand, on `main`, and finished with `success`. For
  `hex-failed-…` any other end counts, also cut off or out of time

Of several for the same archive the newest counts, so a later `failed` or `waits`
beats an older `cleared`. No answer means not cleared, and neither do more than 100
artifacts of one name: a fork's pull request can leave some, and hide a newer answer. `verdict` in `pick.py` does
exactly this. `result.json` inside is for people: it names each test and what changed.

A version is tried once. **After a look at what changed,** start the workflow by hand
with the version and the archive's SHA-256 in `looked_at`. All tests run again, and
it's cleared only if they're green and it's the same archive. If a run is going on
already, look whether yours really starts after it: GitHub keeps only one waiting,
and the next hourly one takes its place. Artifacts last 90 days; after that the newest
version is tried again by itself.

## The parts

`python3 pick.py 3.9.1` prints the version to test, or nothing. An hour without news
costs one request. A release without the arm64 ZIP or its SHA-256 stops the run.
`--security-repair` waives the three days alone.

`python3 compare.py v3.9.1 v3.9.2` prints JSON. Linux checks tagged source,
bundle declarations, executable paths and the hosts named in HTTP(S) and WebSocket
URLs. Only a host the older app doesn't name counts: in the program, text runs on
behind an address, so whole URLs differ in every release.
On macOS it also checks the developer team, code signatures, entitlements,
Gatekeeper assessment and stapled ticket. A Linux report has `complete: false`.
Static inspection cannot see destinations assembled at runtime or registrations
created outside the bundle. Code changes to a helper under the same path are
not compared byte for byte.

Run `python3 -m unittest` in this folder; it needs no network. The workflow runs the other checks on
disposable Apple Silicon runners only. Each Mac fetches and verifies the same
ZIP before running it. The window test requires every word in order, ignoring
case and punctuation, and compares each paste to the saved text. Closing the
target mid-recording with Return to app enabled must leave History unchanged
and Paste Last must recover the failed dictation in a fresh window.

Hex 3.9.1 declares `copied` but its Mac output handler also reports copy-only as
`pasted`. The event job checks the declaration, the actual clipboard and empty
window, and records the observed phase. It checks the other six phases from
real events, including a failure object with a message.

The first job passes the version on only after checking its form. Names and texts
from a release reach the shell as environment variables alone. Move `ACCEPTED` in
the workflow forward now and then, so that fewer old runs have to be asked.
