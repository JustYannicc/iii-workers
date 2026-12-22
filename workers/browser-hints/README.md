# browser-hints

Suggests an installed worker the first time an agent visits a matching site in a turn. The original browser result stays in place. No permission changes.

## Install

Run alongside harness, browser and agent-guard. Connect and web-sessions supply service and site descriptions when present. From a checkout with dependencies installed, on a scratch engine:

```sh
bundle="$(pnpm pack-worker browser-hints)"
dir="$(mktemp -d)"
mkdir "$dir/browser-hints"
tar -xzf "$bundle" -C "$dir/browser-hints"
pnpm engine --with "$dir/browser-hints"
```

## Quickstart

In a chat already allowed to use the browser, open a site with a registered worker. The first successful `browser::sessions::start` or `browser::navigate` result includes a suggestion such as:

> shop is already connected. Try shop::orders::list or shop::items::search. You can keep using this website. If needed, label the next call “Function missing” or “Worker failed”.

## Configuration

No settings. Every 30 seconds the worker checks installed public functions against `agent-guard::functions`. It considers read functions with the worker's own prefix in the default namespace. Only functions allowed in the current harness step for a connected worker are suggested. Missing account or tool information suppresses the hint. It matches exact page hosts from `web-sessions::sites::hosts`, declared product hosts (optional `vendor_host`) from `connect::services::list` and HTTPS links naming the worker in function descriptions. Conflicting owners are skipped. A site with no matching description gets no suggestion. A service counts as connected only if at least one enabled account does not need another sign-in according to Connect. Function names and descriptions rank matches against words in the path. Only function IDs appear.

## Functions

| Function | Purpose |
| --- | --- |
| `browser-hints::tools` | Before generation, intersect the tools exposed to this step with the local catalog. |
| `browser-hints::reason` | Before a browser call, keep only an exact reason label from the call description. |
| `browser-hints::visit` | After the call, append a hint or record the first successful continuation. |

## Permissions

All three targets are internal to the harness. Hooks fail open and use a local lookup. No lookup calls a service on the navigation path. The original browser permissions still apply.

## Boundaries

A task is one harness session and turn. The worker remembers the last 512 tasks in memory. A restart forgets them. The harness has no delivery acknowledgement. If a reply misses the 75 ms hook deadline, the worker may count a hint that the harness discarded. Connected sites get one reminder on a login, sign-in or new-session path. A page that opens a sign-in dialog without navigating has no such signal.

After a hint, the first successful browser interaction on that site in a later model step adds one `browser_gap` field to the invocation's wide event. Group by worker and host and sum the numeric fields `function_missing`, `worker_failed` and `unspecified`. Only the applicable count is set, to one. The reason is self-reported. The worker never stores the description, page, full address or account. Navigation hooks receive the original result to append to it. Follow-up hooks omit page content.
