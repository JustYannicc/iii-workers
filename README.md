# Check a Hex release

`python3 pick.py 3.9.1` prints the highest newer stable version published at least
72 hours ago. No candidate means empty stdout and no Mac jobs. A selected release
without the arm64 ZIP or its SHA-256 fails selection. Use `--security-repair`
to waive age only. An explicit `--version` can replay the baseline for a smoke test.

`python3 compare.py v3.9.1 v3.9.2` prints JSON. Linux checks tagged source,
bundle declarations, executable paths and the hosts named in HTTP(S) and WebSocket
URLs. Only a host the older app doesn't name counts: in the program, text runs on
behind an address, so whole URLs differ in every release.
On macOS it also checks the developer team, code signatures, entitlements,
Gatekeeper assessment and stapled ticket. A Linux report has `complete: false`.
Static inspection cannot see destinations assembled at runtime or registrations
created outside the bundle. Code changes to a helper under the same path are
not compared byte for byte.

Run `python3 -m unittest -v` offline. The workflow runs the other checks on
disposable Apple Silicon runners only. Each Mac fetches and verifies the same
ZIP before running it. The window test requires every word in order, ignoring
case and punctuation, and compares each paste to the saved text. Closing the
target mid-recording with Return to app enabled must leave History unchanged
and Paste Last must recover the failed dictation in a fresh window.

Hex 3.9.1 declares `copied` but its Mac output handler also reports copy-only as
`pasted`. The event job checks the declaration, the actual clipboard and empty
window, and records the observed phase. It checks the other six phases from
real events, including a failure object with a message.

The final job uploads only `result.json`. A change or a failed check blocks the
run. The artifact includes up to 50 abbreviated changes. The comparison job
prints the full list. No job publishes or installs an update outside its runner.
Advance `BASELINE` in the workflow when the accepted version changes.
