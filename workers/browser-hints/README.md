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

`extra_sites` defaults to `[]`. To associate an exact public product host with a declared worker, set it to a list such as `[{"host":"shop.example.org","worker":"shop","reads":["shop::orders::list"]}]`. The worker must own the declared service with that same ID. Connect does not disclose its name, so verify the association before adding it. Each host appears once. Leave out private addresses, customer sites and unrelated subdomains.

A configured site needs a running owner and a connected default account whose sign-in Connect last recorded a copy of for that worker. Without a record there is no suggestion. The record alone cannot show that the copy was finished or is still in place, so a suggested read can still fail for want of a sign-in. A mapping suggests only the functions in its `reads`, one to eight of them. Name none that changes anything: a guard can list a write as open to agents beside the reads. For a worker without read marks, the guard must also list them as reads. A mapping grants no permissions. Connect must also have seen the account work, so the declared service needs an `identity` request or an `api.check`. Both lists are asked of Connect with `delivery: false`, so a refresh reads no secret.

Every 30 seconds the worker checks installed public functions against `agent-guard::functions`. It considers read functions with the worker's own prefix in the default namespace. Only functions allowed in the current harness step for a connected worker are suggested. Missing account or tool information suppresses the hint. It matches exact page hosts from `web-sessions::sites::hosts`, declared product sites (optional `vendor_host` or `vendor_sites`) from `connect::services::list` and HTTPS links naming the worker in function descriptions. When a service specifies `vendor_reads`, only those functions qualify through its account. A scoped site matches its exact first path segment and prevents a hint for the whole host. Conflicting owners are skipped. A site with no matching description gets no suggestion. A service counts as connected only if Connect says one of its accounts works: a call went through, no later refusal stands, and the service's API is on. An account whose last check got no answer still counts if it worked before and Connect names no trouble with it. One that Connect cannot check counts once a request has shown it works. Function names and descriptions rank matches against words in the path. Only function IDs appear.

## Functions

| Function | Purpose |
| --- | --- |
| `browser-hints::on-config-change` | Reload settings after a configuration change. |
| `browser-hints::tools` | Before generation, intersect the tools exposed to this step with the local catalog. |
| `browser-hints::reason` | Before a browser call, keep only an exact reason label from the call description. |
| `browser-hints::visit` | After the call, append a hint or record the first successful continuation. |

## Permissions

All three targets are internal to the harness. Hooks fail open and use a local lookup. No lookup calls a service on the navigation path. The original browser permissions still apply.

## Boundaries

A task is one harness session and turn. The worker remembers the last 512 tasks in memory. A restart forgets them. The harness has no delivery acknowledgement. If a reply misses the 75 ms hook deadline, the worker may count a hint that the harness discarded. Connected sites get one reminder on a login, sign-in or new-session path. A page that opens a sign-in dialog without navigating has no such signal.

After a hint, the first successful browser interaction on that site in a later model step adds one `browser_gap` field to the invocation's wide event. Group by worker and host and sum the numeric fields `function_missing`, `worker_failed` and `unspecified`. Only the applicable count is set, to one. The reason is self-reported. The worker never stores the description, page, full address or account. Navigation hooks receive the original result to append to it. Follow-up hooks omit page content.
