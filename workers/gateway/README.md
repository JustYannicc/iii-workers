# gateway

Personal mode is the default. Leave `GATEWAY_MODE` unset or set it to `personal`. For the [managed front door](#managed-front-door), set it to `managed`. The separate team runtime still uses `team`, which this entry point refuses. The worker refuses to start with team gateway settings such as `ACCESS_PORT`, `POOL_NAME`, `POOL_LISTEN`, `POOL_ACCOUNTS_FILE`, `POOL_SECRETS_BACKEND`, `POOL_AUDIT_HEALTH` or `POOL_USAGE_HEALTH`, even if the mode is omitted. This prevents shared model traffic from entering personal usage history.

**Where it sits.** iii's `llm-router` and `provider-*` workers are the model layer; this worker does not replace them. The front door is the address their requests go to: a provider's `api_url`. So any worker that calls `router::*`, one pulled from the registry included, gets the subscriptions behind CLIProxyAPI without being changed.

In personal mode the model front door sits in front of [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI).

- **The front door** listens on an address of its own and relays model traffic to the proxy, its bodies byte for byte except for [model lists](#pictures-and-effort-levels-in-the-model-list): the model routes (`/v1/…`, `/v1beta/…`), including HTTP streams and, for uncapped keys, WebSockets. Nothing else the proxy serves is relayed. iii's `llm-router` providers, coding tools and other programs call it as they would call the proxy, so nothing on the engine signs in to a subscription itself. The door records each relayed HTTP request except a capped key’s model list and each upstream Responses turn as a call of `gateway::turn`, with the caller, model, outcome, timings and tokens, never the text.
- **Reads** of the proxy's management API: the subscription accounts it holds, how much of every account's limits is used and when they reset, the models it serves, and the requests each account served. These send GET only and cannot change a proxy.

- **Balancing** proposes shares of new conversations across each vendor's accounts based on what each has left and when it resets. The Models page shows the proposed shares and the current proxy weights. [Balancing](#balancing)

The Models page reads retained usage from a gateway-owned store when a CPA Manager Plus history source is configured.

## Install

```sh
iii call compose::add worker=gateway
```

Set `GATEWAY_INSTANCES` in the worker's environment to a JSON object keyed by instance name. Each entry can allow a management origin and its secret names, a history origin and its secret names, and a traffic origin. Origins include the scheme, host and any port. Omit a route to disable it. List names without the `secret://` prefix. When the variable is unset or does not decode, every route is refused and the worker warns once at start with the code `gateway_instances_missing` or `gateway_instances_invalid`, never the value.

```json
{
  "main": {
    "management": {
      "origin": "https://proxy.example.com",
      "secrets": ["CLIPROXY_MANAGEMENT_KEY"]
    },
    "history": {
      "origin": "https://history.example.com",
      "secrets": ["MANAGER_PLUS_ADMIN_KEY"]
    },
    "trafficOrigin": "https://proxy.example.com"
  }
}
```

**A proxy behind Unix sockets.** When something of yours stands in front of the proxy and is reached by Unix sockets, name them beside the origins:

```json
{
  "main": {
    "management": {
      "origin": "http://proxy.example.com",
      "secrets": ["CLIPROXY_MANAGEMENT_KEY"],
      "socket": "/run/model-proxy/admin.sock",
      "socketSecret": "MODEL_PROXY_DOOR_KEY"
    },
    "trafficOrigin": "http://proxy.example.com",
    "trafficSocket": "/run/model-proxy/traffic.sock",
    "trafficSecret": "MODEL_PROXY_DOOR_KEY",
    "socketsOffFile": "/var/lib/model-proxy/off"
  }
}
```

- **The origin is then a name only,** unless you use `socketsOffFile`. It has to match the instance's `url`, it is the `Host` the proxy sees, and nobody looks it up. It starts with `http://`, since a local socket carries plain HTTP.
- **Nothing goes around a socket.** If it isn't there, the request fails; the gateway never tries the address instead.
- **`trafficSecret`** names a secrets entry with a key that whatever stands there knows the gateway by. Give it `gateway` as its only reader. Each model request and WebSocket carries it as `x-model-proxy-door`; a caller's own header of that name is dropped. The gateway reads it at start and asks again every five seconds until it is there; until then model requests get HTTP 503. A new value counts after a restart.
- **`socketSecret`** names the key for the management socket, when it is another one than the instance's `managementKey`.
- **`socketsOffFile` is the way back.** While that file exists, whatever is in it, the gateway leaves the sockets alone and asks the origins, with `managementKey`, from the next request on. Requests on their way end where they began. So the origin stays a real address as long as you want to go back to it.
- Usage history has no socket: `history` always goes to its origin.

The gateway bundle targets Node.js 24. It loads built-in SQLite only when the history store starts. For usage history, set `GATEWAY_HISTORY_ID_SECRET` to the name of a secrets entry containing a random 32-byte key encoded as 64 hexadecimal characters. The key never leaves the gateway, so list that name in no instance's `secrets` in `GATEWAY_INSTANCES`: the gateway refuses to resolve a history key that some destination may receive, and never sends it as a management or history key whatever the lists say. Give the secrets entry `gateway` as its only reader, beside `gateway-history` when you [fetch the history once](#fetching-it-once). Keep the key stable across restarts and restores so imports match retained rows. The older `GATEWAY_HISTORY_ID_KEY` environment variable still works when `GATEWAY_HISTORY_ID_SECRET` is unset; the secrets-backed value takes precedence when both are set. The worker keeps `history.sqlite` in `GATEWAY_DATA_DIR`, which defaults to `~/.local/share/iii-workers/gateway`. Move an existing file with the worker stopped. During the first sync, the gateway rekeys older rows and removes old refusal fingerprints. Set `GATEWAY_PRICES_URL` in the worker's environment to override the price catalogue at `https://models.dev/api.json`.

The balancer always permits `gateway::balance::shares`. Set `GATEWAY_BALANCE_RULES` to a comma-separated list of additional function IDs the balancer may call.

## Quickstart

With an instance in the settings ([Configuration](#configuration)):

```sh
iii call gateway::status
# { "instance": "main", "version": "…", "routingStrategy": "…", "usageStatistics": true,
#   "accounts": { "claude": { "total": 2, "available": 2, "succeeded": …, "failed": … } } }

iii call gateway::accounts::list instance=main
# { "instance": "main", "observedAt": "…", "accounts": [{ "label": "claude-work", "kind": "claude", "available": true,
#   "limits": { "windows": [{ "name": "7d", "usedPercent": 42, "resetsAt": "…" }], "signals": { … } }, … }] }
```

## Configuration

Entry `default-gateway` in the default Compose namespace (`gateway` when started directly). A change applies to the next call, without a restart. A change to `listen` moves the TCP listener at once. The old address stops taking connections, answers already streaming there finish within `streamTotalMinutes` and are then cut, and the new one opens. At shutdown, open connections get 5 seconds, including connections on an old address. The personal Gateway then allows up to one second for HTTP turns and cap writes and one more for turn records. It logs a warning if either wait expires.

| Setting | Default | What it does |
| --- | --- | --- |
| `instances` | `[]` | The instances, the first one the default and the one the front door relays to. Each has `name`, `url`, `managementKey` (`secret://NAME`), `labels` (account index to name) and, when model traffic goes elsewhere than `url`, `trafficUrl`. |
| `caps` | `[]` | [Daily client key caps](#daily-client-key-caps) for requests, tokens or estimated list-price cost in USD, with required model and endpoint lists. Capped keys see only their listed models. Set `showPoolLimits` to `true` on an entry to let that key read the pool’s limits. |
| `dictationCleanup` | `false` | Whether the front door answers the model `voice-cleanup` with the `voice` worker, for [dictation apps](#dictation-apps). |
| `readAloud` | `false` | Whether the front door answers `/v1/audio/speech` with the `voice` worker, for [apps that read aloud](#apps-that-read-aloud). |
| `notForChat` | picture, video, voice and editor models | Which models the front door [marks as not for chatting](#models-that-are-not-for-chatting), by name, with `*` for any text. `[]` leaves the list as the proxy wrote it. |
| `listen` | `127.0.0.1:8317` | TCP address in `host:port` form. Clear it to stop TCP while keeping any Unix listener open. |
| `connectSeconds` | `10` | How long the front door waits for the proxy to accept a connection |
| `streamIdleSeconds` | `120` | How long an answer may be silent before it is cut |
| `streamTotalMinutes` | `25` | The longest one answer may stream |
| `requestSeconds` | `15` | How long one management read may take before it fails as unreachable |
| `timeZone` | Worker host time zone, or `UTC` | IANA time zone for calendar days, forecasts and timestamps on the Models page. |
| `historyMaxPageBytes` | `16777216` | Maximum bytes read from one Manager Plus history response before JSON parsing (1–32 MiB). |
| `historyMaxPagesPerSync` | `100` | Maximum Manager Plus history requests in one sync, including event pages, counts and previews (1–1,000). The next sync resumes where it stopped. |
| `historyMaxFileBytes` | `1073741824` | Maximum size of the history database and SQLite sidecar files (64 MiB–16 GiB); older rows are pruned when space is needed. |
| `historyReconcileDays` | `35` | Completed days in the configured time zone checked for backdated events. Zero disables reconciliation. |
| `historyReconcileRequests` | `40` | Maximum Manager Plus requests per reconciliation run. |
| `historyStaleMinutes` | `10` | Minutes after a history sync completes before another begins. |
| `historyRetentionDays` | `400` | Days of request history to keep. |
| `historyPagePauseMs` | `250` | Milliseconds between pages of imported history. |
| `usageCovers` | `[]` | Which of iii's agents reach a provider through this proxy, for [iii's Usage page](#for-iiis-usage-page): `{ provider, agents, whole }`. |
| `capacitySampleMinutes` | `10` | Minutes between readings of every account's limits, which `gateway::capacity::runway` takes its pace from. `0` stops the readings. |
| `capacityPaceHours` | `3` | Hours of readings the pace of use is taken from. Readings older than twice this are dropped. |
| `capacityWarningHours` | `6` | Hours ahead at which the person's device is told that a limit of all accounts of one kind will be used up; a 5-hour limit within two hours at most. `0` never tells. |
| `balance` | see [Balancing](#balancing) | Proposed shares of new conversations across each vendor's accounts |

```json
{
  "id": "gateway",
  "value": {
    "instances": [
      {
        "name": "main",
        "url": "https://proxy.example.com",
        "managementKey": "secret://CLIPROXY_MANAGEMENT_KEY",
        "history": {
          "url": "https://history.example.com",
          "adminKey": "secret://MANAGER_PLUS_ADMIN_KEY"
        },
        "labels": { "0123456789abcdef": "claude-work" }
      }
    ]
  }
}
```

`url` is where `/v0/management/` is answered (a trailing `/v0/management` is ignored): the proxy itself, with `remote-management.allow-remote: true` and a key set, or a management front that forwards `/v0/management/` with its own copy of the proxy's key, such as CPA Manager Plus (then `managementKey` is the front's admin key). Store the key in iii's `secrets` worker with `gateway` among its consumers.

Add each instance to the server definition with a reference for `managementKey`. The proxy list in Settings is read-only. Fetching usage history regularly also needs a reference for `history.adminKey`; [fetching it once](#fetching-it-once) needs none. Settings shows whether each reference is present and links to Connections. It leaves credential values and references out of the editor.

The first instance is the default. The front door uses its `trafficUrl` or the origin of its `url`. The worker checks the configured origin and secret name against `GATEWAY_INSTANCES` before resolving a secret or opening a connection. `DestinationNotAllowed` names the instance and the setting to correct. The front door returns this error with HTTP 503.

**A refused key is not sent twice.** CLIProxyAPI bans an address for 30 minutes after 5 refused management keys. Until the proxy has accepted a key, the worker sends it on one request at a time, however many calls arrive together. After a 401 it keeps a hash of that key for 30 minutes and answers `ManagementRefused` with `remembered: true` without sending it; a rotated key is tried at once. The proxy forgets refusals only after two quiet hours, so after three a refused key waits 200 minutes. Instances with the same `url` count together, and only a success counts as a key accepted. The count is kept in memory: each restart of the gateway sends a refused key once more. The ban can still come after two wrong new keys right behind three refusals, when a key is revoked while five or more reads are on their way, when refusals get lost on their way back, or when something in front of the proxy answers for it with a success. `gateway::status` sends its requests one after the other, so a key that stops working is refused once. A 403 is `ManagementClosed`: the proxy refuses management from this address, whatever the key (remote management off, or a ban); its reason is passed on.

**Connections shows whether the key works.** The row of the gateway asks `gateway::status` about the first instance. `UnknownInstance` and `KeyUnavailable` show as a key that is not set, `ManagementRefused` as a refused key, and anything else as not checked: a proxy that does not answer, refuses management from here (403) or has no management key (404), an address or key outside `GATEWAY_INSTANCES`, or a key the secret store does not hand out. The usage history key is not part of it. A managed gateway does not serve `gateway::status`, so its row says only where the key is.

**A private certificate authority:** Node's process-wide trust options (`NODE_OPTIONS=--use-system-ca` or `NODE_EXTRA_CA_CERTS=<file>`) affect every HTTPS client in the worker. When only the Manager Plus history source uses a private CA, set `GATEWAY_HISTORY_CA_FILE` to the path of a PEM file containing its one root certificate. Only the history client trusts that certificate; it does not add Node's bundled or system roots. The front door and other clients keep Node's default trust. If the variable is unset, history uses today's default behavior. If the file is missing, unreadable or invalid, history sync returns `HistoryReadFailure` and warns once; model traffic keeps running.

## Weekly tool usage

In team mode the Models page calls `gateway::team::tools {}` for [Ledger’s released tool counts](https://github.com/JustYannicc/iii-workers/blob/main/workers/ledger/README.md#weekly-tool-counts). Expand a week to see the connector and action rows behind its totals. Weeks run Monday through Sunday in UTC. The four-week window advances on Tuesday at 00:00 UTC. The report covers Codex successes and Claude Code successes and reported failures. Recognized calls exclude the unknown action. Reported failures include only released failure counts.

“No counts released” covers both missing and withheld weeks. “Not released” is never a zero. **Which calls count?** on the page holds these rules. A failed or unexpected answer clears the figures and offers a retry. The section stays hidden without a configured team pool. Personal mode makes no tool report call.

When changing the collector’s connector and action catalogue, update `toolActionPairs` in [the dashboard contract](https://github.com/JustYannicc/iii-workers/blob/main/packages/health-contract/src/tools.ts) in the same change. Keep the pairs in release order. The dashboard refuses the entire report if it encounters an unfamiliar or out-of-order action.

## Usage history

Set an instance's optional `history.url` to the CPA Manager Plus panel base URL and grant `gateway` access to the secret named by `history.adminKey`. The secret holds the Manager Plus admin key. To keep that key off the machine, leave `history.adminKey` out and [fetch the history once](#fetching-it-once). After a 401 or 403, the gateway remembers the refusal in memory until the setting or secret value changes or the worker restarts.

With `history` configured, the gateway records model turns it relays through `trafficSocket` itself, including failed replies. It starts with the first such turn and saves the time it covers every two minutes while idle. Gaps before that turn and between runs stay visible. Requests sent to the plain origin still come from Manager Plus. The gateway skips its own refusals, model lists and dictation clean-ups.

Each turn uses the proxy trace or WebSocket response ID to avoid counting a repeat. Without either, it gets a new ID. A valid HTTP trace identifies the account. The gateway uses the account’s latest recorded lab, then the model name if it recognizes it. Missing token counts stay unknown. Spending cap estimates never enter the history.

While counting turns for a proxy behind a door with `management.socket`, the gateway reads up to 200 records from the door’s usage feed every 15 seconds. A read empties those records from the queue. Only a unique match by model, token counts and start time fills in the account for a ChatGPT WebSocket turn. Other turns stay **Unattributed**. The feed never adds usage.

The gateway writes after the reply. If the history file or key is unavailable or the calendar is being rebuilt, up to 10,000 turns wait in memory. The oldest go first when the queue fills. The gateway warns about lost turns and tries to finish pending writes during shutdown. A stop can lose turns still in memory.

An import starts after startup configuration arrives. One timer is re-armed after each sync, including a failed attempt, for when the history becomes stale. Reads use the data already saved. The first import pages backward in batches of 5,000 up to the retention cutoff, with `historyPagePauseMs` between pages. `historyMaxPageBytes` caps each response before JSON parsing; `historyMaxPagesPerSync` caps Manager Plus requests across pages, counts and previews in one sync. An interrupted backfill resumes from its saved cursor on the next sync. Each sync prunes rows older than `historyRetentionDays` in batches. SQLite reuses freed pages for new imports. Each committed page saves its cursor with its rows. Each incremental sync revisits the last covered day to pick up late arrivals. Scheduled syncs also compare counts on the last `historyReconcileDays` completed days in the configured time zone. A completed sweep waits a day before it runs again. The gateway asks for `events_page.limit: 1` to read `events.total_count` without timeline percentiles. Each run makes at most `historyReconcileRequests` reconciliation requests, within the overall page-request cap. A day with a different count is reread to add missing events. A deletion and insertion that cancel each other on the same day stay undetected. `historyMaxFileBytes` caps the history database and its WAL and shared-memory sidecars. When space is needed for a bounded page or the file reaches its quota, the gateway compacts SQLite, removes the oldest events until 15% of the space is free if that is not enough, and warns with the number pruned. Compacting needs free disk space of about twice the history’s size: one copy in SQLite’s temporary folder and one beside the file. It also fails while another program, such as a backup, reads the file. The first failure stops the sync before another event is removed, the status names it as the last error, and the next sync tries again. This can shorten the history below `historyRetentionDays`. Status exposes the first and last observed request, row counts by month in the configured time zone, the last completed sync and the last error. Manager Plus offers timestamp-ordered event pagination and the bounded count. [Pagination](https://github.com/cpamp-hq/cpamp/blob/e188cd8ac4a9ef7a9875d37480a301f29997905d/apps/manager-server/internal/repository/usageevent/analytics.go#L2604-L2625) · [Count](https://github.com/cpamp-hq/cpamp/blob/e188cd8ac4a9ef7a9875d37480a301f29997905d/apps/manager-server/internal/service/monitoring/service.go#L1323-L1335)

A stock `database` connection has no per-worker access control, so the history is kept in a file of the gateway's own. SQLite runs on a dedicated thread. The SQLite database stores deduplicated events, daily totals by lab, model and account, and hourly totals by lab. Changing `timeZone` groups retained events by the new calendar days in batches during the sync. Reads report that history is being rebuilt while a source has partially updated buckets. The importer uses HMAC-SHA-256 for both forms of event ID and for account identifiers other than the proxy's 16-character lowercase hex indexes. It keys the previous digests so existing rows still match on reimport. It keeps model and provider names up to 100 characters containing only letters, digits, `.`, `_`, `-`, `:` and `/`. It hashes other names and groups their usage under unknown names. The daily models.dev refresh retains the last successful catalogue, and the estimated cost counts requests with unknown prices separately. Usage projections use the observed requests, tokens and prices. Capacity forecasts require historical quota readings.

Manager Plus records each proxy attempt, including front-door traffic. The importer counts those attempts once. The gateway keeps balance emails in memory from the latest account read.

### Fetching it once

Manager Plus has one key, its admin key, which can also change the proxy's settings and accounts. To show earlier usage without keeping that key on the gateway's machine, leave `history.adminKey` out, with `"secrets": []` for the instance's `history` in `GATEWAY_INSTANCES`: the gateway then serves what is in its history file, keeps the file in order and fetches nothing. A command fills the file, run on the gateway's machine and as its user, with the worker's `III_URL` and `GATEWAY_*` environment:

```sh
node dist/index.js history fetch < request.json
```

Every field is required, and any other is refused:

| Field on stdin | Meaning |
| --- | --- |
| `adminKey` | The Manager Plus admin key. It is held in memory only. |
| `instance`, `url` | The instance's name and its `history.url`, as in the settings. The key goes to this address alone, and only if `GATEWAY_INSTANCES` has it as the instance's `history` origin. |
| `timeZone`, `requestSeconds` | As in the settings. A file whose days follow another time zone is refused. |
| `historyRetentionDays`, `historyMaxFileBytes` | As in the settings. The first says how far back the first fetch asks. At the second the command stops; a request takes about 600 bytes. |

- **It is a process of its own,** so its memory is not the gateway's, and the gateway can run or restart meanwhile. It first prints the file it writes to: this has to be the gateway's.
- **It only adds requests.** Old ones are removed by the gateway alone, by its own `historyRetentionDays` and `historyMaxFileBytes`, with or without a key. Its size limit waits until a fetch is through, also one that stopped halfway, and for every instance, since they share the file: where it is the lower one, the oldest requests go then.
- **It goes on where an earlier one stopped.** While Manager Plus is away, each request is asked again every 30 seconds for about twenty minutes. A refused key, or any other answer that waiting does not mend, ends it at once.
- **A later fetch** takes the last covered day again and everything since. It needs the same key for the ids, and another one is refused. With `GATEWAY_HISTORY_ID_SECRET`, list `gateway-history` beside `gateway` among that secret's consumers and set `III_URL`: the command joins the engine under this name to read the secret, and for nothing else.
- **At the end it prints** the number of requests in the file and their span, or one line that says why it stopped, with exit code 1.

`gateway::history::status` separates `importedRows` and `liveRows`. While the gateway records turns, the Models page follows the current time. When neither recording nor importing, the status gives `endedAt` for the last time covered and `unfinished` until the first fetch is through. An interrupted later one leaves `endedAt` where it was. The Models page shows its ranges up to that day and says both. Once the end is more than a day old it shows no forecasts.

### For iii's Usage page

iii's `usage` worker shows what was used in iii. A worker that knows what somebody's other tools used can add that, and the gateway is one: `gateway::usage::source` answers from the usage history of the first instance, per day in UTC, provider and model. The page finds it by its name. Without a history the answer is empty and the page stays as it is.

- **Nothing is counted twice.** A request in the history doesn't say which tool sent it, and iii's own turns are among them. So the page takes either the gateway's number or iii's for a provider and day, never both. For that it has to know which of iii's agents come through the proxy: name them in `usageCovers`, each with the name the Usage page shows. `provider` is the history's name for it, `claude`, `codex`, `xai` or whatever Manager Plus recorded. Set `whole` to `false` when one of the agents also reaches the provider another way; the page then says "at least". A provider you leave out is answered with no agent and `whole: false`.
- **A day is `complete`** once the history covers all of it. It isn't when it has old requests that Manager Plus recorded before it told input and cache apart: their input comes out too low.
- **Costs** are the provider's list prices. A model without one has no `cost_usd`, and `unpriced` counts its requests.
- **What isn't in it:** accounts, hours, ids. Names the history keeps only as a hash are together under `unknown`.
- **Who may call it:** workers and the console, no agent, since it says how much somebody used in all their tools. It can't be observed either.
- **Its table** in the history file, `utc_days`, is kept by SQLite itself while requests come and go. A file from before gets it at the next start, from the requests it has. Until then the function says so.

## Team usage certificates

A team writer restart leaves a gap in daily usage even on a clean drain. See [restarts and daily usage](TEAM.md#restarts-and-daily-usage) for the warning and the effect on comparisons.

Only the team outbox tracks contributors. Each writer serves one pool. Set the same fixed `LEDGER_ZONE` on the writer and the Ledger report service (default UTC). Ledger supplies the local midnight boundaries, including short and long days.

With `witnessVersion: 1`, a certified quarter guarantees at least three distinct owners in the certified group each had a final, non-denied attempt admitted in that quarter with known input and output and a positive token total. The pool, each team and each team/provider/model cell qualify independently. Each needs three witnesses with the same directory revision and history. Re-enrollment can give one person a new owner ID, so witnesses from different directories never count together. Once a group qualifies, its total includes all measured tokens in that group for the quarter, including those from other revisions. Those tokens cannot remove any of the three positive contributions. A certificate says nothing about how many owners contributed to a particular breakdown such as cache reads or failures. Older seals without the version counted admissions alone. Readers requiring completed usage must ignore their certificates, including a true day flag.

Pass the same verified owner ID from `begin` to `finish(id, status, usage, "terminal", caller)`. The writer checks the pairing with a per-delivery tag held only in memory until settlement or quarter close. Only a committed settlement confirmed before the quarter ends can supply a witness. Missing or mismatched callers, nonfinal retries and attempts still in flight at close supply none. A later retry uses its own admission quarter. PostgreSQL chooses the admission quarter under lock. If the database clock crosses the boundary during selection, the writer checks the next quarter once. When the Gateway reads a different quarter, the two samples must be within one second of each other. Delivery and sealing wait for both clocks.

The admission commit callback confirms delivery coverage immediately, even after close. The writer checks database time separately after admission and settlement. A failed or slow check (100 ms or more) at either stage excludes the attempt as a witness. Its measured tokens count in that quarter if the group qualified without it. The seal waits for delivery. On a serialization failure, the router rechecks the lease before it releases the rolled-back reservation and retries admission. A lost confirmation, rollback without a retry or expired delivery leaves a gap.

Team requests share one transport deadline across queue waits, retries and streaming. Both `POOL_TOTAL_MS` (default 3,600,000) and `POOL_MAX_WAIT_MS` (default 5,000) accept at most 3,600,000 ms. Cancellation ends a queue wait. Writes in progress finish or fault the writer. Allow a further minute for settlement and four minutes for delivery and sealing when planning a daily release. This assumes healthy clocks, at most 512 ready deliveries through the target quarter, at most five quarters to seal and maintenance passes no more than 20 seconds apart including execution. A stalled writer or a larger backlog can delay a seal beyond this allowance.

The last quarter seal of each local day carries `poolDaySafe`. Only `true` certifies that at least three distinct owners contributed across that day. The three witnesses must share one directory revision and history, even across quarters. A missing flag or seal, a mid-day restart or a gap in sealed quarters leaves the day uncertified. Missing or invalid evidence supplies no witness and cannot cancel other witnesses. The flag never qualifies individual quarters, teams or models. Their existing checks still apply.

Each group tracks the first eight directories with qualifying settlements in its window. Later directories cannot supply witnesses or evict earlier ones. The writer keeps up to two keyed owner tags per tracked directory in memory. It discards them as soon as any directory qualifies the group or the database clock first reaches the next quarter (the next local day for the day certificate). If observations stop, cleanup waits for the next observation or process exit. No owner IDs or contributor counts go into the certificate or database. A new writer starts empty.

## Functions

| Function | Input | Returns | Fails with |
| --- | --- | --- | --- |
| `gateway::status` | `{ "instance"?: string }` | version, commit, build date, `usageStatistics`, `routingStrategy`, accounts counted by vendor | any read failure |
| `gateway::accounts::list` | `{ "instance"?: string }` | `weeklyReservePercent?`, `speeds?`, `learningSpeed?` and every account: `label`, `email?`, `index`, `kind`, `plan`, `enabled`, `available`, `status`, `cooldowns`, `lastError`, `nextRetryAt`, `limits`, `modelLimits` | any read failure |
| `gateway::models::list` | `{ "instance"?: string }` | the models, each with its vendors and number of accounts | any read failure |
| `gateway::usage::overview` | `{ from, to, instance? }` | daily lab totals, the previous period, hourly patterns and recent failure counts | `HistoryReadFailure`, `DestinationNotAllowed` |
| `gateway::usage::series` | `{ from, to, instance? }` | daily model totals by lab | `HistoryReadFailure`, `DestinationNotAllowed` |
| `gateway::capacity::runway` | `{ instance?, kind? }` | per kind of account: when it runs dry at the pace of the last `capacityPaceHours` (`dryAt`), when a window first resets after that (`backAt`), the pace, what is left, each account's longest window, and whether the kind runs out within 72 hours by three paces (`outlook`) | `UnknownInstance`, `CapacityReadFailure` |
| `gateway::usage::forecast` | `{ from, to, instance? }` | projections for requests, tokens and estimated API cost | `HistoryReadFailure`, `DestinationNotAllowed` |
| `gateway::usage::accounts` | `{ from, to, instance?, cursor? }` | paged daily usage per account | `HistoryReadFailure`, `DestinationNotAllowed` |
| `gateway::claude::accounts::describe` | `{}` | Claude Code account capabilities (usage only) | — |
| `gateway::codex::accounts::describe` | `{}` | Codex account capabilities (usage only) | — |
| `gateway::claude::accounts::list` | `{ harness?: "claude-code" }` | Claude accounts turned on at the first proxy, in proxy order. Both lists share one proxy read per 30 seconds. Usage is null without an observed, unexpired reading. | `ReadFailure` |
| `gateway::codex::accounts::list` | `{ harness?: "codex" }` | Codex accounts turned on at the first proxy, in proxy order. Both lists share one proxy read per 30 seconds. Usage is null without an observed, unexpired reading. | `ReadFailure` |
| `gateway::usage::source` | `{ from, to }`, days in UTC, both included, at most 366 | `{ title, until_ms, covers, days }`, for [iii's Usage page](#for-iiis-usage-page) | `HistoryReadFailure`, `DestinationNotAllowed` |
| `gateway::history::status` | `{ instance? }` | configured source, retention, import counts and sync status | `HistoryReadFailure`, `DestinationNotAllowed` |
| `gateway::history::sync` | `{ instance? }` | number of new rows imported | `HistoryReadFailure`, `DestinationNotAllowed`. Internal. |
| `gateway::capacity::sample` | `{}` | accounts and instances read | `CapacityReadFailure`. Internal: the gateway's own timer calls it every `capacitySampleMinutes`. |
| `gateway::usage::read` | `{ "instance"?: string }` | per account: requests succeeded and failed since the proxy started, and per 10 minutes for the last 200 minutes; `enteredKeys`: how many API keys are entered at the proxy per provider and the requests that went over them, or `"unknown"` | any read failure |
| `gateway::accounts::set-enabled` | `{ "index": string, "enabled": boolean, "instance"?: string }` | `{ index, enabled }` | a read failure, `AccountNotFound` |
| `gateway::accounts::remove` | `{ "index": string, "instance"?: string }` | `{ index, removed }` | a read failure, `AccountNotFound` |
| `gateway::resets::list` | `{ "index"?: string, "instance"?: string }` | per Claude and Codex account: `state: "read"` with `resets` (`left`, `batches` with `until`, `refills`, `blocked?`, `offer?`), `unanswered?` and, for one `index`, `limits?` and `holder?`; or `state: "unknown"` with `reason` | any read failure |
| `gateway::resets::use` | `{ "account", "index", "offer", "instance"? }` | `{ provider, outcome, earlier?, limits?, warning? }` | a read failure, `ResetRefused` |
| `gateway::resets::use-when-empty` | `{ "instance"? }` | `{ instance, used?: { at, label, left, outcome }, nothing?: reason, lately? }` | a read failure, `ResetRefused` |
| `gateway::resets::used` | `{ "instance"? }` | what `use-when-empty` used, the latest first. The page only. | a read failure, `ResetRefused` |
| `gateway::resets::allow` | `{ "on" }` | `{ on }`: whether `use-when-empty` may use any. The page only. | `ResetRefused` |
| `gateway::sign-in::start` | `{ "provider": "claude" \| "codex" \| "xai" \| "antigravity" \| "kimi" \| "devin" \| "meta", "instance"?: string }` | `{ provider, state, url, flow, userCode? }`: `flow` is `redirect` or `device` | a read failure, `SignInRefused` |
| `gateway::sign-in::finish` | `{ "provider", "state", "redirectUrl", "instance"? }` | `{ status: wait \| ok \| error, error? }` | a read failure, `SignInRefused` |
| `gateway::sign-in::status` | `{ "state", "instance"? }` | `{ status, error? }` | any read failure |
| `gateway::sign-in::cancel` | `{ "state", "instance"? }` | `{ cancelled }` | any read failure |
| `gateway::caps::list` | `{}` | daily caps by client label, with measured and estimated spend | `CapReadFailure` |
| `gateway::turn` | one turn's facts | `{}` | Private. The door calls it for each HTTP request, upstream Responses turn, failed upstream handshake or other relayed WebSocket session. |
| `gateway::balance::shares` | `{ accounts, now, settings }` | per vendor: `even`, and per account `share`, `weight`, `reason`, `why`, `left?`, `resetsAt?`, `until?` | nothing: pure |
| `gateway::balance::explain` | `{ "instance"?: string }` | `{ instance, issue?, applying?, vendors }`. `applying` names the providers whose shares are written and what was left alone. Each vendor has a mode, account shares, proposed weights, `proxyWeight`, reasons, `workedOutAt` and `trigger` | `UnknownInstance`, `BalanceFailed` |
| `gateway::balance::apply` | `{ "provider": "claude" \| "codex", "on": boolean, "inUse": ("claude" \| "codex")[], "instance"?: string }` | `{ providers, notes, unfinished }`: whose shares are written from now on, and what was left as somebody else changed it. `inUse` is what the person saw: nothing is changed when others are in use by now (`changed_meanwhile`). Stopping the last provider puts everything back. Only the Models page can call it. | `UnknownInstance`, `BalanceFailed`, `DestinationNotAllowed` |
| `gateway::balance::run` | `{ "trigger": string[], "instance"?: string }` | `{ instance, vendors, issue?, nextAt? }` | a read failure or `BalanceFailed`. The balancer's triggers call it. |

`instance` is a name from the settings; without it the first instance is read. An account is named by its `index` from `gateway::accounts::list`; the proxy's file name for it, which holds the email, is looked up there and sent only to the proxy.

**Signing in** runs the proxy's own OAuth sessions. Signing in, enabling or disabling an account, and removing an account are app calls from Models. In a redirect flow (Claude, Codex, Antigravity, Devin) the person opens `url`, signs in, and the browser lands on an address on localhost or 127.0.0.1 that may not load: `gateway::sign-in::finish` hands that address over. When the proxy can take that address itself, the sign-in completes without it, and `gateway::sign-in::status` says ok. In a device flow (xAI, Meta, Kimi) the person enters `userCode` at `url`, and only `status` follows.

## The accounts page

The worker puts a page into iii's console, **Models**, the way a stock worker does: `ui/` is built with `@iii-dev/console-ui` (`node ui/build.mjs`; `pnpm pack-worker` runs it), and an internal function of the worker serves `ui/dist` to the console through `ade::ui::asset`. It shows account health, current limits, proposed shares and proxy weights, and has controls for [using those shares](#balancing), turning accounts on or off, removing them, signing them in and [using a limit reset](#limit-resets). An account’s email stays covered until you point at it, and its tag, such as `claude-1a2b3c`, always stands beside it. While the console’s broadcast mode is on, the page shows no email at all, and its questions name an account by its tag. With a CPA Manager Plus history source, Models shows recorded requests, tokens, estimated API cost, hourly patterns, recent failures and usage by lab, model and account. Its usage projections use recorded activity. The personal overview shows the average weekly share left across each provider’s serving accounts, with the age of the readings. A missing reading or reset time leaves the needle off. Gateway tracks limits for Claude and Codex only. Any other lab, such as xAI or Antigravity, says **Limits not tracked**. Without a [history source](#usage-history) the page says that none is set up and leaves out the usage figures. **View accounts** opens the provider’s accounts.

**Coming back to the page.** On a personal Gateway the page shows what it last read at once when you return to it in the same tab, with its age, while it reads everything again. The console tab keeps these answers in memory for an hour after the page closes, and nothing is stored. Until the new answer is there, the account buttons, **Use one** and **Use these shares** stay locked. The old figures stay only when a read got no answer: the Gateway or the proxy was away, too slow or, for the proxy, answered with a server error. Any other failure clears them, as do changed settings. Turning an account on or off, removing it, signing in, using a reset, a balance run or using the shares (the shares alone) and a history sync drop what they change, from this page at any time and from elsewhere while it is open. What changed elsewhere while it was closed is shown as it was, with its age and locked, until it is read again. Usage history comes back only as a whole. The mode, a sign-in under way and how a reset went are never kept, and the team page keeps nothing.

On a personal Gateway, **Weekly quota remaining** shows the average share of the week left across serving accounts, with each account counting equally. Green means above the reserve, orange means at or below it, and red means empty. Each tick into red represents one more account in the [weekly shortfall estimate](#weekly-shortfall). The needle stops at the fourth tick for larger estimates, with an arrow and the full count. Without an estimate, an empty dial has no ticks and the needle stops at the edge of red. A grey dial has no complete reading.

Choose **Details → Change** or open **Gateway → Capacity forecast → Weekly reserve (%)**. The default is 10%, including on an older account list that omits `weeklyReservePercent`. Choose a whole percentage from 0 to 90. Zero removes the orange band and reserve mark. This setting also controls the weekly **Running low** warning and leaves routing weights alone. A projected run-out or blocked accounts can still trigger a warning when the weekly share is green.

Each section of the orange and green arc represents one account. The reserve boundary can split a section. Above 24 accounts the dial groups them by five, increasing the group size by five for every 120 accounts. **Details** gives the exact count and the age of the readings.

On a personal Gateway the visible Models page reads the proxy’s account list about once a minute. It does not request fresh quota from the provider. Six readings supply five minutes of use. Gateway compares the pace with at least three active hour blocks from the previous six hours of capacity samples. Gateway uses a temporary key to match a subscription across samples without storing its email. An account without a reported email is matched by its proxy index and plan. Restarting Gateway discards the key. **Details** says **Learning the usual speed** while Gateway collects the minute readings and three active hours for comparison. Earlier samples remain readable for the runway. Readings ten minutes old, changed accounts, gaps, resets within a block and sparse use can leave the dial without a speed.

A surge needs three separate increases. After dropping the largest increase and its duration, the rate must reach twice the median and at least 1.25 times the highest comparable hourly rate. Only then can the needle move below the weekly share left. Gateway projects use of the five-hour limit (or the weekly limit when there is no common five-hour reading) up to the first reset or five hours ahead, whichever comes first. The lower of that share and the weekly balance sets the needle. A burst does not change the runway or the balancing rule.

On a team Gateway the overview reads `gateway::team::gauges {}` for [projected spare quota](TEAM.md#projected-spare-quota) against the reserve. Select **Show forecast** for the full capacity plan. Running it on request avoids a second costly replay when the page opens.

**Read failures:** `UnknownInstance` (no instance by that name, or none configured), `DestinationNotAllowed` (the instance's origin or secret name is outside `GATEWAY_INSTANCES`), `KeyUnavailable` (no usable key: none under its `secret://` name, not given to the gateway, or empty), `KeyUnread` (the secret store did not hand the key out just now), `ManagementRefused` (401), `ManagementClosed` (403), `InstanceUnreachable` (no connection, an address that is no URL, or no full answer within `requestSeconds`), `UnexpectedAnswer` (another status, or a body that is not CLIProxyAPI v8.1's).

### Limits

On the personal Models overview, **Left right now** shows each reported five-hour session, week and model week. Each segment is one subscription. Green is above the reserve, orange is at or below it, and a red outline means empty. A striped segment has no usable reading. A plain outline means the window reset and the next reading has yet to arrive. Readings at least an hour old are dimmed and show their age, as **oldest read** when others are newer. The age stands beside the lab’s name. A model’s own week is read only when that model answers, so its row gives its own age when the lab’s line doesn’t. An account that is cooling down, used up or refused takes no requests, so its reading only gets older: it is named on its own (**1 of 9 cooling down, last read 4d 23h ago**) and leaves the age of the others alone. What is left is rounded down everywhere, so no figure shows more than there is.

The percentage averages the subscriptions with readings, counting each equally. A partial row shows how many it covers. Disabled and signed-out accounts are excluded. Hover, focus or tap a row for the earliest reset, the percentage points it would restore at current use, and a marker for the average share of time left. Simultaneous resets count together. The visible page rereads the proxy’s account list every minute. This never asks a provider for a fresh reading.

`limits` is what the vendor said on the last answer the account gave, as the proxy recorded it (`quota.signals` in its account list), read into windows:

| Field | Meaning |
| --- | --- |
| `name` | The vendor's window: `7d`, `5h`, or per-model ones such as `7d_oi` for Claude; `primary`, `secondary` or a named additional limit for Codex. A window the vendor reports as 0 minutes long is left out. |
| `usedPercent`, `leftPercent` | Claude sends a fraction (`utilization` 0.85 is 85 percent), Codex a percent |
| `resetsAt` | When the window resets, from the vendor's Unix time (or, for Codex, seconds after the answer) |
| `status` | The vendor's word: `allowed`, `allowed_warning`, `rejected` |
| `windowMinutes`, `limitReached` | When the vendor sends them |

`signals` keeps every limit header as recorded, except Claude's `*-Usage-Scope`, which identifies rather than measures. `modelLimits` holds the same per model. An account that has served nothing since the proxy started has no figures; the worker never sends a request to get some.

Claude subscription answers carry the weekly window (`7d`) and the overall status, and on some models a further weekly window such as `7d_oi`; a `5h` window is read when the vendor sends one. Codex answers carry `x-codex-primary-used-percent`, `-window-minutes`, `-reset-at` and `-reset-after-seconds`, and the same for `secondary`; which window is the week is told by its minutes (10080), not its name, and a plan with one window reports the other as 0 minutes. Codex also sends credits (`x-codex-credits-*`) and its active limit, kept in `signals`.

### Limit resets

Claude and Codex give accounts limit resets: each refills a limit at once, may end on a date and cannot be undone. On a personal Gateway each Claude and Codex account on **Models** shows how many it has, what using one refills, and until when. **Use one** uses the one of that line that ends first.

**What it says.** `None` means the vendor was asked and there are none. `Unknown` always comes with the reason. A reset that cannot be used now says why (paused, not started, cooling down, only once a limit is reached) and has no button.

**What a reset refills.** Claude's grants are read from `gives_back_weekly` (a Fable reset), `type` (`session`, `weekly`, `full`) and `clears` (`five_hour`, `seven_day`). When those say nothing known or contradict each other, the page says "Claude does not say which limits it refills". OpenAI names no limit for a Codex credit, so the page says that and quotes OpenAI's own sentence when there is one. Neither vendor documents these endpoints. The requests follow [T3 Code](https://github.com/pingdotgg/t3code).

**When it reads.** The vendors are asked when the page opens, on **Read resets again**, and after an account is signed in, turned on or off, or a reset is used. No timer asks them. Coming back to the page shows the last count with its time, and **Use one** waits for the new one. It costs two requests per Claude account and one per Codex account, through the proxy's `api-call` with the account's own sign-in. The addresses are fixed in the code. The proxy does not list which organization a Claude account belongs to, so the account's own profile says it; without it the resets are unknown.

**The question.** **Use one** first reads that account again and then asks. The question says which reset it would use when several end on different dates. It names the account as that read found it (address, plan, Claude's organization, and its label with the start of its index, so two accounts with one address or one label stay apart), what is refilled, how much of each affected limit is left now (rounded down, as everywhere on the page), when it refills by itself, that it cannot be undone, and how many of that kind are left afterwards. A figure the vendor does not give is called unknown. A question left open for more than two minutes is read and asked again. When the read finds another account than the row shows, nothing is asked and the accounts are read again.

**At the press** the Gateway reads the account once more and sends nothing when:

- another account is behind the index, or the account is gone or turned off (a ChatGPT workspace seat counts as an account of its own, and a sign-in without an address is unknown);
- anything in the offer changed: the count, the date, what it refills, or any press since the question;
- another use of the account is still open;
- the page is not connected to iii: a press made then is refused, not sent later.

It then records the press in iii's state (scope `gateway.resets`) by compare-and-set and sends it, once. Two tabs, a double press or a second Gateway on the engine cannot both send.

| `outcome` | Meaning |
| --- | --- |
| `reset` | Used. The Gateway clears the proxy's pause for the account (`warning: "cooldown_not_cleared"` when that fails) and reads the limits again. |
| `already_used` | The vendor says this one was used before. |
| `not_needed`, `not_offered`, `cooldown`, `signed_out`, `not_allowed`, `rate_limited`, `not_sent` | This press used nothing. |
| `no_answer` | Sent, and nobody knows whether it was used: a timeout, a restart, or an answer that settles nothing. |

**After `no_answer`** nothing is sent again by itself. The account is held for three minutes from the send, longer than the proxy waits for a vendor. After that a new reading brings the button back, and the row keeps saying that an earlier use got no answer while the vendor may still have that reset: listed with the same count, being redeemed, or not readable. The Gateway keeps the use until the vendor says the reset is used, whatever a later press is told, whatever one reading leaves out and wherever the vendor moves the end. Until then every press of that reset with that count carries the same request id, so a vendor that honours the id can tell it is the same use. Neither vendor promises that. A later press that used nothing says so of itself, and names the earlier one (`earlier`). Where iii's state worker fails around a press, the row errs towards "may have been used".

**When everything is used up.** `gateway::resets::use-when-empty` uses one saved Claude reset where there is need, and decides that by itself: a caller only says that it is time to look. It does nothing until a person switches it on above the accounts on **Models**; it is off by default, and Claude is not asked before that. The switch is `gateway::resets::allow`, which answers the gateway's own page alone, like the button for one reset. It is kept in `resets-when-empty-allowed.json` in `GATEWAY_DATA_DIR`, which nothing else writes, not in the gateway's settings or in iii's state: nothing anybody writes there switches it on. A reset this gateway already has on its way when it is switched off may still be used, and the page says so. Gateways with data folders of their own have a switch each. It asks Claude about every Claude account and uses one only when all of this holds:

- the account's week is used up (99 % or more) and renews by itself in more than 12 hours; used-up five hours or the limit of one model do not count;
- Claude says the reset refills the week and can be used now; of an account the one that ends first goes, and of several accounts the one whose own week renews last. A reset that ends within 24 hours goes before both;
- no other Claude account has room (under 97 % of its week), or the reset would end within 24 hours anyway. An account that cannot be read counts as having room, one that is turned off or that the proxy lists as signed out does not count;
- the account got none this way in the last 24 hours, and no earlier use of it is still without an answer.

The use goes the same way as a press on the page: written down first, sent once, never again by itself. A use without an answer is that day's one, and so is one that was refused. While a reset may still be on its way for any account, also one a person sent, nothing is used: before it sends one, it reads every account a second time and makes sure that none had a press meanwhile. The day's uses are noted twice: in iii's state, and in `resets-when-empty.json` beside the switch in `GATEWAY_DATA_DIR`, which only the gateway writes, by Claude's account. So a list that somebody deletes in the state makes no room for a second use, and one subscription behind two proxies of this gateway counts once. Without that note nothing is sent: where the file is damaged, every call says `no_record` until somebody removes it, best a day after the last use. Claude is asked once in five minutes at most, however often the function is called. Calls at the same time wait for one another, so ten chats use one reset, and the others are told of it (`lately`). It answers what it used, by the account's label and with how many are left, or why nothing. It only knows the free resets Claude has given, and buys nothing. Each use is told once on the person's device, where iii's notify worker has one (the account only in iii, not on a locked screen), and stands above the accounts on **Models**: when, for which account, what Claude answered and how many are left.

**Who can choose one.** Only a person on the page. `gateway::resets::list`, `gateway::resets::use`, `gateway::resets::used` and `gateway::resets::allow` say `callers: "app"`, so an agent's session, `mcp-apps`, a schedule and any other worker are refused; what that check cannot stop is in iii-effect's [Who may call it](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect/README.md#who-may-call-it). `iii-permissions.yaml` and agent-guard's default list deny them to agents too, the default list with the whole group. A deployment with iii's `approval-gate` adds them to the gate's `never` list, which no mode or grant lifts. Where agents may call `gateway::resets::use-when-empty`, both lists name the other four instead of `gateway::resets::*`.

**Personal mode only.** A managed Gateway does not register the functions: there Watch's grant coordination owns resets. There is no list of allowed accounts to fill in, since a personal Gateway manages only the accounts its owner signed in to its proxy. Do not sign an account that a team pool coordinates in to a personal proxy as well: neither side sees the other's uses.

**What is kept.** The state holds, per account, the number of presses and, for each one nobody answered, a hash of the reset, its count and end, a random request id and a time; the account itself is a hash. The Gateway's logs, events and traces get the vendor, what was refilled and the outcome, never an account, a label, an email address or an id. iii's state worker traces what it stores, so that whole record is in its spans.

### Account privacy

`gateway::accounts::list`, `gateway::usage::accounts` and `gateway::balance::explain` return available account emails only to the gateway worker and console callers, never through `mcp-apps`, where every call is an agent's. `gateway::resets::list` does the same for one account's email and Claude organization name, for the question before a reset is used, and no other worker may observe it. Both `callers: "app"` and `appCaller` accept any caller whose name starts with `browser:`, so pages from other workers in the same console can read these emails too. Account emails stay out of events, logs, traces and stored history. The worker also keeps the proxy's file paths, raw account IDs and API keys out of function results and wide events. Each account has a label from the instance's `labels` setting or defaults to `<kind>-<first 6 of index>`. The `index` is the proxy's hash for the account. A vendor error keeps its type and message, with email addresses replaced by `[email]`.

## Balancing

**The rule.** Per vendor, each account's share of new conversations is `left ÷ time`, normalised over the vendor's accounts: `left` is one minus what is used of the account's longest limit window (by its minutes, else its name: Claude's `7d`, Codex's `primary` of 10080 minutes); `time` is the time until that window resets, at least `minTimeSeconds`. An account about to reset with something left gets most new conversations; one with a week ahead gets few, so it is still there when the others are spent. An account that is used up, refused (`rejected` in any of its own windows), cooling down, turned off or unavailable gets no share until it comes back. A reading is valid when it has a time and its window has not reset since; one invalid reading makes the whole vendor even (`unknown: even`), and the account's next answer is its new reading. Per-model windows (such as Claude's `7d_oi`, and every Codex window but `primary` and `secondary`) never count, here and in the capacity runway.

A weight is the share as a whole number out of 100. Only an account skipped by a pin or held in reserve may have weight 0. The gateway validates the accounts and weights for every vendor before keeping the rule's result.

`watch` works out and displays the proposed shares alongside the weights read from the proxy.

**Applying them.** The mode alone writes nothing. A person switches the writing on per provider, with **Use these shares** on its card under **Where new conversations go**, and off with **Stop using them**. Both ask first and say what happens to running conversations. When somebody switched a provider since the page read what is in use, nothing is changed and the page says so (`gateway::balance::apply`, which only the Models page can call; agents, other workers and the balancer itself cannot, and no setting does it). A team or managed gateway does not serve the function. Then:

- The proxy keeps each conversation on its account (`routing.session-affinity`) and spreads new ones by weight (`routing.strategy: weighted-round-robin`). A conversation moves when its account is used up or fails, and when a person sets the account to `skip`: then at its next request, and it does not come back when the `skip` goes. A new weight above 0 moves none.
- After a run, a weight that moved by at least `minChange` points is written, at most once per `minWriteGapSeconds` and provider. 0 means never in the proxy, so only an account a person set to `skip` gets it; every other one keeps at least 1, whatever its reading says.
- **What somebody else changed stays.** The gateway keeps what the proxy had before and every weight it wrote in iii's state, and saves that before it writes. A weight that is neither is left alone and named on the page. When the strategy was changed, no weight is written until it is weighted again. This also holds after a crash between two writes.
- **Switching it off** puts back the strategy, the weights and the stickiness the proxy had before, where they are still the gateway's own. An interrupted one is finished by the next run, before anything else. A switch-on that is cut while the proxy takes the two settings counts as off, for every provider, and is put back the same way. Stopping one provider while the other stays on changes nothing in the proxy at once: the next run puts its weights back, as it does for a provider whose mode is set to `off`. Such a provider stays switched on, and the proxy keeps spreading by weight, until it is stopped on the page too. Switch it off before you remove the gateway or change the proxy's address: the weights are in the proxy's account files and outlast it.
- **What the proxy does itself:** every change of the strategy makes it forget which account a conversation is on, so running conversations can move once at switch-on and once at switch-off. Its first configuration change through this API also saves an old configuration file in the proxy's current layout, which switching off does not turn back.
- **It refuses to switch on** when the proxy's file names a strategy the proxy itself would not take back, when the provider's mode is `off`, or when an account of the other provider has a weight of 0 that the gateway did not write and that does nothing yet: the strategy counts for the whole proxy, and that account would get nothing from then on. For the same reason a weight of 0 from before is put back as 1 while other providers stay on, and as 0 once everything is switched off.

**When it runs.** Nothing runs on an interval. The shares are worked out after a model turn through the front door (turns that arrive within 2 seconds of each other are one run, so a burst costs one read of the accounts), after `set-enabled`, `remove` or a sign-in that finished ok, at one timer set for the earliest future reset or cooldown end (replaced on every run), when a request arrives and the last run is older than `staleMinutes` (the request is not held up), when the `balance` settings change, and when the worker starts.

| `balance` setting | Default | What it does |
| --- | --- | --- |
| `mode` | `{}` | Set each vendor to `off` to skip it or `watch` to work out and keep its shares. The default is `watch`. |
| `rule` | `gateway::balance::shares` | Function with the same input and output as the built-in rule. A rule outside `GATEWAY_BALANCE_RULES` falls back to `gateway::balance::shares` and the Models page shows why. |
| `window` | `long` | `long`: the longest window an account reports; `short`: the shortest |
| `minTimeSeconds` | `60` | The least the time to a reset counts as |
| `unknown` | `even` | An account without a valid reading: `even` shares the vendor evenly; `average` gives only that account the average share |
| `planSize` | `false` | Multiply what is left by the plan's size (20 for a Max 20x plan, else 1) |
| `reservePercent` | `0` | No share for an account with less than this percent left |
| `pins` | `{}` | Per account index: a fixed share in percent, or `skip` |
| `minChange` | `5` | Points out of 100 a weight must move before it is written, once a person applies the shares |
| `minWriteGapSeconds` | `60` | The least time between two writes for one provider, since each one makes the proxy count its requests from zero |
| `staleMinutes` | `10` | A request after this long without a run starts one |

```json
{
  "balance": {
    "mode": { "claude": "watch", "codex": "off" },
    "pins": { "0123456789abcdef": "skip" }
  }
}
```

The gateway keeps the latest result for each instance and vendor at `latest/<instance>/<vendor>` in iii's `gateway.balance` state scope. It names accounts by index and label.

## Weekly shortfall

When every serving account reports at least 100% of its weekly quota used, **Do we have enough accounts?** estimates how many more accounts of the same plan would cover use until the first reset. For example, three accounts spent in five days suggest another 1.2 allowances for the two days left, or about two accounts. The page waits until at least two days have passed in the week that resets first. It measures the pace from the start of that week to the latest empty reading, using at least two days. It rounds the elapsed time up and time remaining down to whole minutes, counting the final partial minute as one, then rounds the account count up.

The estimate assumes separate, equal allowances. It requires a common known plan, valid readings and reset times, and distinct sign-ins for multiple accounts. It counts only the current accounts and their current weekly windows. If the pool has been empty for a while, the estimate can still be too low. A later refusal with quota headers can replace the original empty reading. Refreshing the account list alone preserves the observation time. Staggered resets and changes in accounts can also hide earlier demand. A burst that ends can make the estimate too high. Five-hour and model-specific limits can still stop requests.

## Capacity runway

`gateway::capacity::runway` says when each kind of account runs dry at the pace of the last hours, so a person or an automation can see it coming and check it every half hour.

- **Readings.** Every `capacitySampleMinutes` (10 by default) the gateway reads each instance's accounts and keeps, per account, its longest window: the used share and when the window resets. The readings live in iii's state, scope `gateway.balance`, under `samples/<instance>`, and are dropped after twice `capacityPaceHours`.
- **Pace.** The pace is how much the used shares grew over the last `capacityPaceHours` (3 by default), summed over the accounts of a kind, per hour. A window that reset between two readings adds nothing; resets up to five minutes apart are the same one, since a vendor can state it a little differently in every answer.
- **Running dry.** The runway takes what is left now on the available accounts (nothing for one without a reading of its own), uses it up at that pace, and gives an account's used share back when its window resets on the way. The answer per kind:
  - `dryAt`: when nothing is left;
  - `backAt`: the first reset after that;
  - `status`: `runs-dry`, or `lasts` (no use, or more than 14 days at this pace), or `unknown` (fewer than two readings 20 minutes apart).
- **Warning.** After each reading the gateway tells the person's device, through the queue of [`notify`](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify), when a limit of all accounts of a kind will be used up soon, or is. Without a device (`notify::status` is not there, or does not say `device: true`) nothing is sent, nor from a reading older than two samples. With `capacitySampleMinutes` at `0` there are no readings and no warnings.
  - It takes each limit by itself, which is another question than the runway's: the longest one of every account (usually the week) within `capacityWarningHours` at the pace of `capacityPaceHours`, and the five hours below it within two hours at the pace of the last hour. The message names the limit, the pace, the time it runs out and the first reset after that, by the `timeZone` setting; it is urgent only once nothing is left. The five hours need `capacitySampleMinutes` at 50 or less, better below 30, since their pace is that of one hour.
  - An account that nobody has read yet counts as having quota, and a window that renewed since as a whole one; where the proxy started again and knows nothing, the last reading stands. One the vendor holds back has nothing left of the limit that ends with the hold; a pause of up to half an hour that ends with none is the proxy's own, and says nothing. One that is turned off, signed out or unpaid, or that shares another's subscription, is left out; an error of the vendor's that passes leaves an account the quota it has. Where an account has no five-hour limit, that limit is not told of.
  - Once for each time: running dry is news again only after quota came back, by a renewal, a used limit reset or another account, and while it still runs dry only where the end is over an hour later than the one told. Of the five hours, whose accounts renew one after the other, most has to come back of what the accounts can give back: one that its week holds back, or that is left out, does not count. An account that was left out and is listed again counts once it was read anew. Where the pace changed after a forecast, so that the end came over an hour sooner or later, that nothing is left is told once more when it is so. That holds across a restart.
  - Once that time is over, or another message about the same limit takes its place, the gateway takes the message back (`notify::withdraw`): iii stops showing it and the device is asked to drop it. It does so after the new warnings of that reading. One that `notify` did not take back is asked for again after the next reading, the last 20 of each limit at most. At `capacityWarningHours` `0` those that stand are taken back too. Where a limit is not looked at any more, since its kind has no account left that can be used, an account has no five-hour limit now, the instance is gone, or there is no reading newer than two samples (`capacitySampleMinutes` at `0`, the proxy away), the message stands until that ends or `notify` drops it after 14 days.
  - A limit of one model alone, such as a week of its own, is not looked at. Team pools have the alarms of [`watch`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watch) instead.
- **Outlook.** One pace is a poor guess of the days ahead: a burst or a quiet night bends it. So `outlook` plays the longest limit of all usable accounts forward by three: the last 3 hours, 24 hours and 7 days. It looks 72 hours ahead:
  - `runs-out`: every pace that could be read says so, two of them at least; `from` and `to` are the earliest and the latest time, `backAt` is the first reset after `to`;
  - `may-run-out`: one does and another does not, or there is only one; `from` is the earliest time;
  - `lasts`: none of at least two does, also without the accounts that nobody has read.

  A pace counts once half of the hours it looks back were read, so the week's joins after three and a half days. It is the use of every account that was read, also of one that is gone since: the others carry it now. Only time between two readings of the same account counts, no more than two and a half hours apart, so neither a gap nor a new account bends it. For it the gateway keeps one short reading an hour for seven days, apart from the recent ones, under `trail/<instance>`. What an account has _now_ is only ever taken from the last hours, and `unread` counts the accounts without such a reading. There is no outlook while too little was read (sure words need the second pace, after about 12 hours), while the accounts nobody has read decide it, while nothing is left, once the last reading (`readAt`) is older than two `capacitySampleMinutes` (`validUntil`), and from a change to an account made through the gateway until the next reading (the gateway forgets the change when it restarts, not the reading). If the hourly readings cannot be kept or read, only the outlook suffers: the readings, the runway and the warning go on.

  The Models page shows the outlook under **Do we have enough accounts?** as **Running out**, **May run out** or **Covered**. Without an outlook `noOutlook` says why, and the page puts it in a sentence behind **No forecast**; neither is there where nothing is left or no account can be used. Where no account can serve now, the page says that first. No pace can know that a vendor resets a limit before its time, or that a day will be busier than those before it.

- **Accuracy of `dryAt`.** It is a straight line through the recent pace: a burst of use pulls `dryAt` closer, a quiet hour pushes it out.

## Managed front door

Set `GATEWAY_MODE=managed` only when a separate managed worker owns model admission, routing, usage and access. The Models page shows team health even during an outage. Personal history, key caps, balancing and proxy management do not run in this mode. The gateway never switches to a personal proxy.

Both modes register nine app-only team reads for pool status, health, planning status, gauges, [subscription balances](TEAM.md#subscription-balances), Claude weekly limits, tool usage, model usage and the capacity forecast. In personal mode each returns `TeamNotConfigured` without contacting a source worker. In managed mode the administrator dashboard reads planning advice separately from health. A failed planning read reports a fixed error without exposing the source's message.

The [managed release](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/release.md#opt-in-to-a-supervised-gateway) leaves Gateway stopped by default. On a dedicated, trusted host, add `--profile supervised-front` to the installed `start` or `upgrade` command only if the supervisor supports it and the verified `release.json` declares `"managedGateway": true`. Otherwise leave Gateway stopped. Never attach a standalone Gateway to the pool engine.

### Requirements for adoption

- Trust Gateway with the whole pool. The supervised Gateway connects to the pool's iii engine through `III_URL`. It can read plaintext metered keys and read, replace or delete credentials on that engine. A separate UID and a read-only socket mount do not limit engine calls. Keep both managers, the console, functions, logs and traces private to administrators.
- Let the supervisor start one Gateway per writer attempt. Before opening ingress, verify the current generation and the supervisor's availability record, then check readiness, sign-in and a synthetic turn. Rehearse shutdown and rollback with the exact release.
- The packaged entry is `node /opt/pool/worker/dist/index.js`. Check the dedicated Gateway UID, shared primary GID and absence of supplementary groups. In the example, Gateway runs as `10003:10004` and Pools as `10002:10004` under the same UID mapping. The supervisor mounts the writer's private socket directory read-only at the same absolute path on the Gateway. The writer owns the directory (0710) and socket (0660). The example uses `/run/managed/worker.sock`.
- The default `listen` address, `127.0.0.1:8317`, is private to the task. Its readiness probe can pass while host requests still fail. Follow the release guide to configure the listener and check the host endpoint at `127.0.0.1:18317`. An empty `listen` disables the listener. The listener speaks plain HTTP. Require trusted TLS termination and restrict ingress to the intended model, sign-in and administration routes. Keep probes private. Verify member and administrator separation before opening traffic.
- Close ingress and fence the old writer before replacement. Each request checks the configured socket path afresh. Neither the path nor a matching peer UID identifies a generation. The Gateway cannot follow a new volume or engine namespace automatically. Keep traffic closed until the socket mount and engine connection both reach the current generation and readiness and isolation have been verified again.

### Configuration and replies

Use Linux with an executable `/usr/bin/python3` and the [unix-peer socket layout](https://github.com/JustYannicc/iii-workers/tree/main/packages/unix-peer). Give the gateway an absolute socket path in `GATEWAY_MANAGED_SOCKET`, its own numeric UID in `GATEWAY_MANAGED_LOCAL_UID`, the worker's distinct UID in `GATEWAY_MANAGED_PEER_UID` and the shared primary GID in `GATEWAY_MANAGED_PEER_GID`. Use positive decimal IDs. Keep `caps` and `instances` empty and omit `GATEWAY_INSTANCES`, `ACCESS_PORT` and all `POOL_*` variables. Only managed mode accepts `GATEWAY_MANAGED_*` settings. `GATEWAY_MANAGED_CONSOLE=1` makes Gateway answer the engine's three questions about sessions on the pool's [console port](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/release.md#publish-the-console-port), `gateway::console::admit`, `gateway::console::register` and `gateway::console::observe`. Gateway then offers its Models page to the console on that port instead of one in its own namespace. That page (`ui/pool.tsx`) has the team panels only. Its tabs connect in the namespace `console`, and Gateway takes its panel and mode calls from there: from connections named `browser:…` that the engine has in that namespace, and from no other worker there. A connection reaches that namespace through the console port, which admits only sessions that `gateway::console::admit` accepts, or from the pool's two trusted managers. The launcher sets it with `--console`. Without it that port refuses everyone. A peer check confirms the local connection identity. Both services must trust the host.

The same listener serves model requests and WebSocket upgrades, including model discovery. Each handover uses a fresh verified connection. Model bodies are limited to 8 MiB. The gateway streams the worker's response and never records a personal turn. Tool uploads to `/access/v1/tools` produce no request record, including refusals and disconnects. Other managed handovers record only their class, status, duration and managed flag. The personal `/v1/iii` routes return 404.

For inference, model discovery and WebSocket handshakes, the Gateway returns a local 503 with `Retry-After: 5` if it wrote nothing to the worker, so trying again cannot run a turn twice. If a write may have occurred and no reply headers arrive, it returns 502 with the plain text `Gateway could not confirm the outcome.`, `x-should-retry: false` and no `Retry-After`. A turn may have run or a key validation may have counted against the caller's limit. Disable automatic retries in clients that ignore this hint. A worker's own 503 keeps its retry advice, including `Retry-After: 1` for an identity outage and `Retry-After: 5` for unavailable inventory. A stream that fails after headers is cut.

Only exact POST targets in the [shared route table](https://github.com/JustYannicc/iii-workers/blob/main/packages/managed-contract/src/routes.ts) are eligible for access and pool administration. Send JSON with one positive, unpadded `Content-Length` and no query string. The worker decides which operations are available. The gateway never retries. It forwards a complete control reply with the writer's HTTP status, body bytes, `Content-Type`, `Content-Length`, `Cache-Control` and `Retry-After` when present. Private `X-Pool-*` headers stay off the public HTTP and WebSocket connections.

The gateway uses plain text for local control failures. Only a device poll limited before handover gets a local 400 with `{"source":"gateway","error":"slow_down"}`. A failed connection before sending returns 503 without `Retry-After`. A lost, incomplete or oversized reply after a write returns 502 with `x-should-retry: false`. Treat the outcome as unconfirmed. Only the writer can return an exact JSON refusal. Its 503 `{"error":"managed_unavailable"}` establishes refusal for a model policy change or key revocation. A disconnect remains unconfirmed on any 503.

Control requests share 32 connections with at most four per peer. The default peer is the direct client, grouping IPv6 clients by /64. Set `GATEWAY_MANAGED_HOST_IPV6_RANGE` to a host-assigned IPv6 CIDR to count its clients individually. Administrator starts also share a /48 limit. Behind a proxy clients share limits unless `GATEWAY_MANAGED_TRUSTED_HOP` names the proxy's exact IP and it appends the client address to `X-Forwarded-For`. Only that hop's rightmost entry is used.

`GET /livez` checks the process. `GET /readyz` returns a single `ready` boolean and status 200 or 503. The gateway polls `pools::status` every five seconds with a two-second timeout. After an answer that is not ready, or none, it asks again after half a second, or after as long as a slower answer took. It has 120 such questions. Each ready answer gives two back, up to 120, and without any left it asks every five seconds. After `busy` it asks again after two seconds, and a pool that was ready stays open for up to ten seconds after that answer: it still serves, it is only too slow to look at itself. Failed, incompatible or older-than-ten-second readings stop handover. A ready response also requires a successful peer check. Readiness grants no access.

In a supervised pool the supervisor stops Gateway only after the writer has ended, so [running answers finish](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/supervisor.md#running-answers). On its own shutdown the managed Gateway stops accepting requests on every listener, including existing connections. It interrupts dashboard reads immediately and gives active HTTP exchanges 3.5 seconds to finish. If the worker may have received a request but the Gateway has yet to send reply headers, the Gateway sends a plain 502 with `x-should-retry: false` and no `Retry-After`. It allows up to 250 ms to flush. A stream or WebSocket that already started can be cut. A client that loses the connection may still have spent a turn. Personal mode keeps its five-second grace.

## The front door

In personal mode the front door relays model traffic to the first instance’s `trafficUrl`, falling back to the origin of its `url`. The TCP address comes from `listen`.

To add a Unix socket, set `GATEWAY_UNIX_LISTEN` in the worker’s environment to an absolute socket path in a directory only the operator can modify. Leave it unset to serve TCP alone. Use a path distinct from `GATEWAY_MANAGED_SOCKET`. Managed mode ignores the personal listener. Both listeners use the same route, framing and upgrade checks. The worker sets mode `0660`. Set the group on the process or service unit and give clients in that group permission to traverse the directory. The worker replaces a stale socket only if it refuses a connection and still names the same socket. It leaves live listeners, files and symlinks alone. A bind failure is logged and the other listener can still run.

- **Model routes only.** It relays a request whose path is a plain path under `/v1/` or `/v1beta/` (OpenAI's and Anthropic's routes, Gemini's), and answers anything else with 404 itself: the proxy's management API and page and its sign-in callbacks stay at the proxy's own address, so whoever reaches the front door reaches models and nothing more, even holding the proxy's management key. A path with a `.` or `..` segment, an empty segment or percent-encoding is refused too, so no spelling of another route gets through, and so are a target in absolute form (`http://example.com/…`) and `CONNECT`. Under `/v1/` it refuses what CLIProxyAPI serves there that is no model call through the front door: `/v1/tunnel` (a WebSocket relay between peers) and the realtime and live routes (`/v1/realtime…`, `/v1/live…`, some of which mint a short-lived key), which stay at the proxy's own address. A refused request never opens a connection to the proxy.
- **The door builds the request it sends.** Never a copy of the caller's: `GET` or `POST` only (any other method gets 405), the checked path and query, and only headers on an allowlist of names: the key (`Authorization`, `x-api-key`), content negotiation, the vendors' version and feature headers (`anthropic-*`, `openai-*`, `x-codex-*`, `x-openai-*`, `x-goog-*`, `x-stainless-*`) and the session ids below. Anything else, a caller's `Connection`, `Forwarded`, `X-Forwarded-*` or `X-Real-IP` among them, is not sent, and `Host` is the proxy's. The door decides the framing: a `GET` carries no body (one with a body gets 400), a `POST`'s body goes on with the door's own `Content-Length` or chunks, framing stated two ways gets 400, and a caller's `Connection` header removes nothing. Every request goes to the proxy on a connection of its own, so nothing one caller sends reaches the proxy on another's.
- **The answer comes back untouched**, except for [model lists](#pictures-and-effort-levels-in-the-model-list), piece by piece as the proxy sends it, repeated headers kept; only hop-by-hop headers (`Connection`, `Transfer-Encoding`, …) belong to each side's own connection.
- **WebSocket upgrades** are available only to [uncapped keys](#daily-client-key-caps). The door handles `GET /v1/responses` itself. It refuses subprotocol offers with HTTP 400, opens its own connection to the proxy and waits for a valid 101 before accepting the client. Neither side negotiates compression. A refused or failed upstream handshake records one `gateway::turn` with the HTTP status when available. A 429 also triggers balancing. Valid upgrades on other model paths still pass through byte for byte and produce one record at close. A successful raw upgrade adds no turn or duration to conversation totals. Non-model paths get 404.
- **Responses messages.** The client must send JSON text with a nonblank string `type`. Binary or unreadable messages close the connection with policy code 1008. Both sockets use the `ws` default maximum of 100 MiB per message, allowing a reconnect to carry a transcript with images. A slow reader slows the sender too.
- **One turn per upstream response.** The personal Gateway records a `gateway::turn` for each generating response with reported usage, including automatic successors after steering. A client frame alone opens nothing. The first upstream event naming an ID starts timing. The response ends on `response.completed`, `response.done`, `response.failed`, `response.incomplete`, cancellation or a matching error. `responseKey` holds the first 32 hex digits of the response ID’s SHA-256. Duplicates are suppressed for the life of the socket. Across reconnects the running Gateway remembers the 65,536 most recent response fingerprints, scoped by proxy instance. A restart clears this history. An unmeasured response may later contribute one measured turn if a replay supplies counts. Once the Gateway records partial usage, a later replay cannot revise it.
- **Missing opening event.** A completion can carry usage even without an opening event. An explicit zero counts. When the proxy gives only a total, `tokens.total` preserves it. Each counter uses the last value the proxy reported, including partial usage before a disconnect. A response without usable counts has `usageUnknown: true` in a separate `gateway.response` event and adds nothing to conversation usage.
- **Preparation.** Warm-ups produce `gateway.preparation` events and add nothing to conversation totals. The Gateway recognizes the proxy’s `resp_prewarm_` IDs and explicit links to a `generate: false` request. When a native reply omits its link and only preparations are pending, it is a preparation too. When both kinds are pending without a reliable link, positive output identifies generation. Otherwise the Gateway preserves the reported counters separately in `gateway.response` with `requestAttribution: "ambiguous"`.
- **Errors.** An error naming an open response ends that response. A refusal naming only a client frame through `error.event_id` leaves every response open, even one linked to that frame. Its own terminal event can still report usage. The door trims client event IDs with the same Unicode whitespace rules as Go’s `strings.TrimSpace`. It remembers up to 128 pending IDs as fingerprints and keeps established links while responses are open. A reference shared by outstanding frames cannot establish preparation. A socket error with status 429 also triggers balancing. The separate `gateway.socket-error` event gives the instance, optional status and attribution (`client-event` or `unattributed`).
- **Interrupts.** An incomplete response with reason `interrupted` ends its matching response as `client-gone`. [HTTP fallback](https://github.com/router-for-me/CLIProxyAPI/blob/bdfbde680ea9ab11d8d8565cf4dc451234caea05/sdk/api/handlers/openai/openai_responses_websocket_forward.go#L392-L416) can echo a different target ID. An unmatched interruption without usage leaves every response open and creates no record. The door keeps a fingerprint of each pending interrupt target. When the proxy echoes it for a different ID and only one response was active at the interrupt, that response can still report usage. It no longer blocks attribution of later refusals to a new request.
- **Disconnects.** A client disconnect stops the upstream immediately. A proxy close reaches the client with the same code when valid. Responses still open retain their observed usage and get `closedBy: "socket"`. Their duration is an upper bound because the response may have ended earlier. A client close records `client-gone`, a proxy close records `upstream-failed` and a timeout records `timed-out`. An idle socket adds no turn.
- **Per-key caps.** A capped key's upgrade is refused with 403 `cap_websocket_unsupported` before the door opens a socket to the proxy or records anything. This version does not check a per-key cap on each `response.create`.
- **Bounded.** A caller has 20 seconds to send a request's headers and 5 minutes for the whole request, and each listener holds at most 512 connections at once. A refused request's connection is closed at once.
- **No key of its own.** The caller's key (`Authorization` or `x-api-key`) passes through and the proxy checks it. So a caller needs a client key of the proxy, as it would to call the proxy directly.
- **Limits** (settings): connecting (`connectSeconds`), silence once an answer has started (`streamIdleSeconds`; the wait for its first byte counts only against the total), one answer in total (`streamTotalMinutes`). A WebSocket has the same idle and total limits, on traffic in either direction. A caller that hangs up closes the request to the proxy at once, so the vendor stops too.
- **Each turn is recorded** after it ends, as one call of `gateway::turn`: one trace and one wide event on the engine. It holds the caller's key as `key-<first 6 of its SHA-256>`, the user agent's first word, the conversation (the tool's thread id, hashed, when it sends one), path, status, outcome, time to the first byte when known, duration, the model and tokens read from the answer, and, on HTTP, the proxy’s `X-Cpa-Trace-Id`. New records include `transport` (`http` or `websocket`). Older records remain readable through the `websocket` boolean. On HTTP, model and tokens are read from a copy of the answer (decompressed first when the proxy compressed it): `model` and `usage` for Anthropic Messages, OpenAI Responses and Chat Completions, or `modelVersion` and `usageMetadata` for native Gemini. The door reads whole answers and streams. No text of a request or an answer is kept or logged. A record that cannot be sent never holds up or breaks the relay.
- **A turn cut by the listener** has outcome `interrupted` and only the token counts the provider reported before the cut. With no counts it has `usageUnknown: true`. The cap tally still uses the caller cancellation calculation for a cut, or the failure bound if the stream already reported an error. If the price lookup stalls during shutdown, the turn can be recorded without pricing. The next start settles any leftover reservation. Answers that finish within the grace keep their normal outcome.
- **Optional labels.** `X-Signalbox-Priority` sets `priority` to `high`, `normal` or `low`. `X-Signalbox-Box` sets `box` to a public label of 1–64 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. Keep secrets out of it. The door reads these headers once per HTTP request or WebSocket handshake, strips both before forwarding and ignores invalid values. The labels are recorded only and never affect routing or access.
- **Conversations stay on their account** through the proxy's session affinity, keyed by the caller's own session headers, which pass through unchanged: `X-Claude-Code-Session-Id`, Claude Code's `metadata.user_id`, `Session-Id` (Codex), `X-Session-ID`, `X-Session-Affinity`, `X-Client-Request-Id`, then fields of the body. A caller without a session id of its own should send `X-Session-ID` with a stable conversation id; without one the proxy falls back to hashing the conversation's content.
- **One wide event per conversation** as well: its model turns and failures add up (turns, failures, tokens, time) and come out when it has been quiet for an hour. A caller that sends no thread id has one conversation per key and tool.
- **Which account served a turn** is shown in [usage history](#usage-history) when the gateway or Manager Plus identified it.

### Dictation apps

A dictation app that can only call the OpenAI chat API gets its text cleaned up by iii's `voice` worker when it asks for the model `voice-cleanup`. Turn on `dictationCleanup` first. In the app, set the endpoint to `/v1/chat/completions` on the front door, the key to a client key of the proxy and the model to `voice-cleanup`. The door calls `voice::cleanup` with the dictated text and answers as a chat completion, or as a stream if the app asked for one. It needs a `voice` worker that has `voice::cleanup`.

**Voice's settings decide how.** Its `stt.cleanup` settings hold the model, the instructions and the time limit. Name a model there: with an empty one Voice takes the default model of the first provider. `stt.cleanup.enabled` is for Voice's own dictations and changes nothing here: the door asks for the clean-up with each call, so you can have it for your apps and leave it off in iii's console. The app's own prompt is ignored, so a prompt that translates, answers or rewrites only cleans up here. Give such a prompt another model. Voice sends the text to its model through `llm-router`, whose traces keep what they are sent unless it runs with `III_DISABLE_TRACE_PAYLOADS=1`.

**Only the dictation goes to Voice.** The door takes what the app marks as dictated. Prompts, clipboard, screen and memories are left out. VoiceInk's vocabulary goes along as spelling hints, at most 40.

| App | What it sends |
| --- | --- |
| VoiceInk 2.27 and later | The prompt as a system message. The user message ends with a `<TRANSCRIPT>` box, after boxes for the vocabulary, clipboard and screen. A lone `test` is its connection test. |
| TypeWhisper on the Mac | The prompt and screen text as a system message, the dictation between `BEGIN` and `END TYPEWHISPER DICTATED TEXT`. Leave its LLM API on Chat Completions: on another API the text goes to the proxy. |
| TypeWhisper on Windows | The prompt as a system message and the dictation as the user message, or as `sourceText` beside `memories`. |
| Dictate 6.5 and later | One user message: the prompt, then the dictation in a `<text>` box or after `Transcript:`. A prompt for selected text sends the selection in the same box, so it is cleaned up like a dictation. |

Any other request gets 400 with `dictation_unclear`, since cleaning it up could paste a prompt or the clipboard. Work on selected text in VoiceInk gets 400 with `selection_unsupported`.

**When it fails, the app keeps its own text.** Without the function, or when the call fails or takes over 60 seconds, the door answers 503 with `cleanup_unavailable` and `Retry-After: 10`. When Voice does not clean the text up, it hands the text back as it was and the door passes that on with 200: when its model fails, over 5,952 characters or 3,000 words, or under four words. VoiceInk gives up after 7 seconds and asks up to three times, while Voice allows a clean-up 12 seconds: set VoiceInk's timeout above `stt.cleanup.timeout_ms`.

- **What the door answers, the proxy never gets**: a `POST /v1/chat/completions` that names `voice-cleanup` within its first 1 MiB, in any case, with spaces around it or an effort such as `(high)` behind it. Whatever fails, it is not relayed. The door only asks the proxy for `/v1/models` with the caller's key, as [the limits read](#the-pools-limits-for-a-client-get-v1iiilimits) does, and allows 60 clean-ups a minute per key.
- **On any other route the name is a model like any other**, and the proxy gets the request with the text in it: `/v1/responses`, `/v1/messages`, a WebSocket. Coding agents work there, and the door does not hold their requests to look for a name. The same goes for a compressed body.
- **Other requests are unchanged.** While the setting is on, the door reads a `/v1/chat/completions` body until its first `model` and then relays every byte as it came. A body that has not named a model within 1 MiB is relayed. A clean-up over 1 MiB gets 413. A caller that hangs up before its model is known leaves no `gateway::turn`.
- **The model list.** `GET /v1/models` in OpenAI's format gets a `voice-cleanup` row while the setting is on. A capped key sees this row only if its `models` include `voice-cleanup`. A list the proxy compressed goes out uncompressed then. An empty list stays empty.
- **Capped keys** need `voice-cleanup` in `models`, `/v1/chat/completions` in `endpoints` and a limit on `requests` alone. Their app must name the model exactly so. Each clean-up counts as one request, a failed one too. A key with a token or cost limit gets 403 with `cap_not_allowed`, because Voice does not say what a clean-up used.
- **What is recorded.** Its `gateway::turn` has `cleanup`: the text's length before and after, the model Voice used, and `cleaned`, `unchanged` or `skipped`. The text is never logged or recorded.

With the setting off, `voice-cleanup` is a model like any other and is relayed to the proxy, dictation included. Change the app's model before turning it off. Live audio through the door is not supported.

### Apps that read aloud

An app that can call OpenAI's speech API gets a text read by iii's `voice` worker. Turn on `readAloud` first. In the app, set the address to the front door (`/v1/audio/speech`) and the key to a client key of the proxy. The door calls `voice::speak` and answers with the sound as one file.

**Voice's settings decide who reads.** Its presets hold a voice for each language, and it recognises the language itself. The app's `model`, `voice` and `instructions` are ignored, so change the voice on Voice's page and every app follows. If the chosen voice belongs to an online service, the text goes to that service and may cost what the service charges. Voice sends the text through `llm-router`, whose traces keep what they are sent unless it runs with `III_DISABLE_TRACE_PAYLOADS=1`.

- **What goes in:** `input`, at most 4,000 characters, and `speed` from 0.25 to 4. Send a longer text in parts, one sentence or paragraph each: the first sound comes sooner too. If `tts.max_speak_chars` in Voice is set lower, a text over that limit gets a 503.
- **Asking before a service gets the text:** an app can add `agreed`, a list of the providers its person said yes to (`[]` for none yet). If another one would read, Voice refuses before the text leaves, and the door answers 403 with `not_agreed` and that provider as `service: { id, name }`. The app asks, then sends the text again with the `id` in the list. Without `agreed` nobody is asked. This needs `voice` 0.3.15 or later: an older one ignores the list and sends the text to the service all the same.
- **What comes out:** the sound in the format the voice makes, named in `Content-Type`. `response_format` does not change it. Only `pcm` is refused (400, `format_unsupported`), since a caller that asks for it would play the file's header as noise. `stream_format: "sse"` is refused too (400, `stream_unsupported`).
- **While the setting is on, the proxy gets no `POST /v1/audio/speech`,** whatever fails. The door only asks it for `/v1/models` with the caller's key, and allows 60 texts a minute per key. With the setting off, the request is relayed to the proxy like any other, text included.
- **When it fails:** 503 with `speech_unavailable` and `Retry-After: 10` if the function is missing, fails or takes over 180 seconds. Voice's own message may repeat the text, so the door leaves it out. Voice's page shows what is wrong with a voice.
- **A key for reading aloud alone:** give it a [cap](#daily-client-key-caps) with `/v1/audio/speech` in `endpoints`, the name the app sends in `models` and a limit on `requests`. It opens nothing else. Each text counts as one request, a failed one too. A key with a token or cost limit gets 403 with `cap_not_allowed`.
- **What is recorded.** Its `gateway::turn` has `speech`: the text's length, the sound's size and length, and the model and provider Voice used. The text is never logged or recorded.

### Pictures and effort levels in the model list

Anthropic's own `GET /v1/models` says in `capabilities` whether a model takes pictures and which effort levels it has. iii's Anthropic provider offers a choice of effort only for a model that says so, and iii leaves the pictures out of a conversation with a model that does not say it takes them. CLIProxyAPI's Anthropic-format list has no `capabilities`, so the front door adds them. In personal mode the door also adds a row for [dictation apps](#dictation-apps), hides [models that are not for chatting](#models-that-are-not-for-chatting) and shortens lists for [capped keys](#daily-client-key-caps). The managed front door relays to a service that writes its own list in OpenAI's format.

- **Pictures.** `capabilities.image_input` is `supported` for every model the proxy lists as `"owned_by": "anthropic"`, whether or not its levels are known. That comes from [Anthropic's pages](https://platform.claude.com/docs/en/models/overview), by which every current model takes them, and agrees with the proxy's own registry (read at v8.1.31), which the proxy does not pass on in this format. Ids up to generation 3 (`claude-3-…`, `claude-2…`, `claude-instant…`), all retired, say nothing.
- **What is added for effort.** `capabilities.effort` with `low`, `medium`, `high`, `xhigh` and `max`, each supported or not, and `capabilities.thinking` with `adaptive`, which is how the proxy asks a model that has levels to think. Nothing else is claimed: the other fields of Anthropic's format are left out, since the proxy does not tell them. Only a model the proxy lists as `"owned_by": "anthropic"` gets these, and only when the proxy states levels for it; a missing field means unknown, and one already there stays. With `adaptive` stated, iii asks such a model for adaptive thinking even when nobody chose a level, which it did not before. For uncapped keys the rest of this list stays byte for byte, with a new `Content-Length` and no `ETag` or digest headers.
- **Where the levels come from.** From the proxy, by a second `GET /v1/models` with the caller's own key and `grok-shell` in the user agent, which selects the format the proxy has for Grok's client (read at v8.1.29 and v8.1.37). It lists the same ids from the same registry with each model's levels. It also gives low, medium and high to any model of an OpenAI-compatible provider that is configured without levels, which is why another owner's models get nothing, whatever their id; that includes Claude models served through Copilot or Antigravity. The proxy names one owner per id, the account registered last, so an id that a Claude account and Copilot both serve can lose its levels. The door cannot tell a provider that is itself named `anthropic` in the proxy's configuration, or a Vertex model configured as `anthropic/…`, from Anthropic's own. The Codex format (`?client_version=…`) is no source: it gives a model the proxy knows nothing of a GPT model's levels. An id the proxy rewrites for Anthropic clients (`claude-fable-5-dd-…`, another vendor's model) is in no other list, so it gets nothing.
- **When nothing is added.** If the second read fails, takes over 1.5 seconds, is over 1 MiB or cannot be read, the list says pictures only. The door adds no levels without a key in `Authorization: Bearer` or `x-api-key`. For uncapped keys it leaves compressed Anthropic lists and lists over 1 MiB untouched. A caller that sends a bad Bearer key beside a valid `x-api-key` gets its list without levels, since the second read uses the Bearer key. The proxy compresses a list of 1 KiB or more for a client that accepts gzip or zstd. The door unpacks it for a capped key before adding levels. iii's provider does not ask for compression.
- **Load.** The levels are kept in memory for a minute, for one key (by its SHA-256) and one exact list, so a frequent caller costs one more read a minute and never gets what another key's read found. The caller's own list is always read fresh. After a failed read the next waits 10 seconds.

### Models that are not for chatting

Codex's list (`GET /v1/models?client_version=…`) has a field for it: a model with `"visibility": "hide"` stays out of the model picker and still answers whoever asks for it by name. CLIProxyAPI sets it for the picture, video and voice models it knows by name. Any other comes as `"list"`, with a shell and tools like a chat model, so a coding agent offers a video model for a conversation. The front door sets `hide` for those too, and clients that read this list need no names of their own.

- **Which ones.** Those that match `notForChat`, at first `*-image`, `*-image-*`, `*-video`, `*-video-*`, `*-tts`, `*-tts-*`, `gemini-nano-banana-*` and `tab_*` (Google's models that complete text in an editor). A pattern is compared, whatever the case, with the id, the id without a provider's prefix, and the display name with hyphens for spaces. It only ever hides: a model the proxy hides stays hidden.
- **Uncapped keys.** Only visibility changes. The door writes the JSON anew, compressed as the proxy sent it. A list over 8 MiB, one the door cannot read and one without such a model go out as they came.
- **Other formats** have no such field. Anthropic's and OpenAI's lists still name every model the key can see.

### Daily client key caps

Add one entry to `caps` per client key. Give it a `label`, the key's `sha256` (64 hexadecimal digits), `period` set to `"day"`, an IANA `timeZone` such as `"UTC"`, both allow-lists below and at least one daily limit. Compute the digest over the key alone, without a header, prefix or trailing newline. Never put the key in settings. Changes apply to the next request. Unlisted keys have no tally or cap check.

**Both lists are required and must be nonempty.** An entry without them, or with an endpoint the front door never relays (a trailing slash, an empty or encoded segment, the gateway's own `/v1/iii` routes), makes the whole `gateway` settings entry invalid. A running gateway then keeps its last accepted settings and ignores every other change in that write; a gateway that starts with it runs on defaults, with no instances, and answers 503 to every key until the entry is fixed.

- `models` lists exact model IDs. For example, `["gpt-6-luna(low)"]` allows only that spelling, including case and suffix. It excludes `gpt-6-luna` and `gpt-6-luna(high)`.
- `endpoints` lists exact paths without query strings. For a client using only Chat Completions, set `["/v1/chat/completions"]`. Neither list expands wildcards.

**Model lists are free.** Existing capped keys now get HTTP 200 on `GET /v1/models` without adding it to `endpoints`, even after the daily limit is reached. This read spends no allowance and records no `gateway::turn`. The proxy still chooses the format from the original query, headers and user agent. The door keeps only exact IDs present in both the resulting list and `models`, in the proxy's order. Other GET paths, including `/v1beta/models` and `/v1/models/ID`, still need an allowed path and a model in the body. Since GET carries no body, they remain closed even on the endpoint list.

- OpenAI and Grok shell use `data[].id`. Codex uses `models[].slug` and keeps the visibility rules above. Anthropic keeps picture and effort information. The door reverses the part after `claude-fable-5-dd-` to recover the original ID, checks and returns that ID, and never guesses from a display name. It rebuilds `first_id` and `last_id` (both empty for an empty list) and sets `has_more` to false.
- The door skips rows without a readable ID. Apart from the changes above and the dictation row, it keeps permitted rows intact, including display names, instructions, descriptions and unfamiliar fields. The offer fields `upgrade`, `availability_nux` and `auto_review_model_override` become `null` when they offer a model outside the key’s list. A name in ordinary text stays.
- The door writes plain JSON with a fresh length and `Cache-Control: no-store`, forwarding no proxy response headers. It can unpack gzip, Brotli, zstd and deflate. An incomplete, unreadable or unexpected answer gets a generic 502, as does a list over 1 MiB (8 MiB for Codex) before or after unpacking.

**Pool limits are private by default.** Existing capped keys now get the same 404 on `GET /v1/iii/limits` as on an unknown path under `/v1/iii`. Set `showPoolLimits: true` in that key's cap to restore access to the [pool reading](#the-pools-limits-for-a-client-get-v1iiilimits) and its own daily tally. Uncapped keys keep their access.

**The allow-lists come first.** Before checking the daily tally or sending a model request upstream, the door checks the path and the JSON body's `model`. An unlisted path, an unlisted or unreadable model, or an `extra_body` field anywhere in the body gets HTTP 403 with `cap_not_allowed`. The `permission_error` message says which list the request missed without naming its contents. This spends no allowance.

Keep the lists narrow. Exact accounting for reported usage is limited to the listed model and endpoint combinations. The tested setup uses one model on Chat Completions. Wider lists need separate accounting checks for their response formats. Missing counts and cancellations use the estimates below.

| Limit | What counts |
| --- | --- |
| `requests` | One per model turn, including failed requests. Reading the model list or pool limits spends none. |
| `tokens` | Input and output tokens. Cached input counts once. Messages reports cache reads and writes separately, while OpenAI includes cached tokens in input. |
| `costUsd` | Estimated API list price in USD, including cache reads and writes at their listed rates or the input rate when omitted. Actual subscription charges can differ. |

**Capped keys are HTTP only.** Use HTTP streaming. Until the door can count each `response.create`, it cannot tell how many turns a WebSocket carries or which models they use. Any cap, even a request-only cap, makes the door refuse the upgrade with HTTP 403 and `cap_websocket_unsupported`. The refusal never reaches the proxy and spends no allowance. In a loopback test, Codex CLI 0.179.0 retried the upgrade before continuing automatically over HTTP. Expect a delay. The HTTP request still needs an allowed model and endpoint and remaining allowance. Other clients may need HTTP streaming configured explicitly. Adding a cap takes effect on the next upgrade. A socket already open stays open, and its closure does not charge the new cap.

Limits are nonnegative. Requests and tokens are whole numbers. Zero blocks model turns immediately. At or above **any** limit the door answers HTTP 429 with `Retry-After` in seconds until the next local day. The message names the limit reached (requests, tokens or estimated cost) and the reset time in the key's time zone. Both 403 and 429 cap refusals are plain JSON even for a stream, for example `{"type":"error","error":{"type":"rate_limit_error","code":"cap_reached","message":"This key's requests for today are used up. It works again at 00:00."}}`. It never relays or counts that refusal. Each request in flight already occupies a request slot. Token and cost limits count completed turns. A turn that crosses either limit finishes, and parallel turns already admitted may also run past it.

The door reads the same copy of the answer as `gateway::turn`. Manager Plus attempts carry no client key and play no part. Allowed token-count calls and completed upstream HTTP 400–499 refusals count one request and zero tokens or dollars. A 429 during a pool cooldown can therefore use a request slot without draining the token or cost allowance. A failed connection or connect timeout counts one request and spends zero tokens and dollars only when `upstreamSent` is false. The relay sets it to true when it flushes the HTTP request to the upstream connection or receives a reply. The proxy may wait until the first model chunk before sending headers. A missing status alone says nothing about whether the request was sent.

After dispatch, a timeout, an upstream 5xx or a broken response body gets the bounded estimate, even after an HTTP 200 with partial counts. The same applies to `error` and `response.failed` events in streams that close normally. A Chat Completions data line carrying a top-level `error` object also counts as a failure. In Anthropic Messages streams the door ignores a zero input placeholder on `message_start` and takes output usage only from `message_delta`.

**Client cancellation.** A caller that hangs up after dispatch gets a `client_cancelled` estimate, even before headers arrive. The door uses positive reported input including cache tokens, or the usual input bound if the count is zero or missing. It counts output flushed to the client socket. A socket write cannot prove that the client read the bytes.

The door separates reported reasoning from the rest of the output to charge it once. Without a usable count, it estimates one token per UTF-8 byte of text and tool argument deltas. Streamed thinking, including Claude thinking deltas, Responses reasoning text and summaries, and Gemini thought parts, counts as output. Gemini inline data, Responses partial images and audio deltas count one token per byte of encoded data. Event framing adds nothing.

The door adds the largest of reported reasoning tokens, the requested reasoning budget and any bound for an unreadable budget. For example, if the proxy reports 20,003 output tokens including 20,000 reasoning tokens and the request sets no budget, the charge is still 20,003 output tokens. A 24,576-token budget makes the estimate 24,579.

After the full model ID passes the allow-list check, the door reads a final suffix such as `(low)` or `(32768)` as a reasoning budget. It can look up the base model for prices and limits. `(auto)`, `(-1)` and `(none)` set no fixed budget. It reads `max_reasoning_tokens`, `reasoning.max_tokens`, `thinking.budget_tokens` and Gemini's `generationConfig.thinkingConfig.thinkingBudget`, including snake case. For named efforts such as `reasoning.effort`, `reasoning_effort`, `output_config.effort` or Gemini's `thinkingLevel`, it uses CLIProxyAPI's estimates of 512 tokens for minimal, 1,024 for low, 8,192 for medium, 24,576 for high, 32,768 for xhigh and 128,000 for max. The door reads each field independently. An unreadable reasoning field contributes the model's output bound for the requested number of candidates. Cancellation can still undercount reasoning that was neither streamed nor reported. A byte estimate or a budget the model used only in part can overcount.

For native Gemini, input includes tool prompts and output includes thinking tokens. Cached content counts once. For Claude through `/v1/responses`, the proxy can fold cache creation into input. Unless the answer gives a cache write count, the door charges the higher of the input and cache write rates for all input other than known cache reads. This can overstate cost.

**Why a short turn can cost a lot.** For a completed turn without readable usage or a bounded upstream failure, the door charges for the largest answer the model can produce, even if the caller requested fewer tokens.

- For a complete, plain text `input` or list of text messages, the input bound is one token per body byte. For stored prompts, earlier responses, conversations, attachments, URLs, tools and other fields the door cannot fully account for, it uses the model's `limit.context`. The door buffers capped request bodies in memory before relay so it can reject duplicate JSON names with HTTP 400. This covers the top level, `reasoning`, `thinking`, `output_config`, `generationConfig` and `generation_config`, including their `thinkingConfig` and `thinking_config` objects. The gateway's 8 MiB buffer limit applies to these requests. Larger bodies get HTTP 413. Neither refusal spends a slot. Uncapped uploads still stream through.
- The output bound is `limit.output` multiplied by the largest supplied candidate count, defaulting to one. The door reads `n`, `candidateCount` and `candidate_count`, including `generationConfig.candidateCount` and `generation_config.candidate_count`. The proxy may change the caller's output limit and reasoning may be billed.
- The price catalogue is the same one usage history reads. The door fetches it on demand without sending any turn data, reuses good results for a day and retries failed or empty reads after 30 seconds. It checks the answer, route and requested model together. If an answer names an unlisted model version, the requested model can still supply the price. When they differ, the higher quote applies. It uses the applicable context tier, including cached input, and the dearest applicable quote for an ambiguous model. Estimated input pays the highest of the input, cache write and cache read rates.
- Unknown prices exhaust the cost allowance alone when token counts are known. Missing usage without a known model or required limits exhausts both token and cost allowances. Request-only caps keep counting. There is no assumed model limit.

**Catalogue outages.** On a failed or empty refresh, the door uses the last good catalogue in memory. After restart it can recover the snapshot saved by usage history for the same catalogue URL. No history import is required for the in-memory cache. Without either source the unknown-price and missing-limit rules apply. Waiting for the catalogue holds a request slot but does not block another admission for that key.

A turn priced this way carries `pricesStale: true` and `pricesSince`, the UTC time the catalogue was fetched. Older history snapshots without a fetch time return null. Both `gateway::caps::list` and the caller's `cap` on `GET /v1/iii/limits` when enabled keep those fields for the rest of the day, even after prices recover. The timestamp describes the most recent stale catalogue used in that day's charges.

**Reading the charges.** The `tokens` field on `gateway::turn` always reflects what the answer reported. Missing or partial counts stay that way. Interrupted turns report only provider counts. For other turns the `gateway::turn` event and span mark estimates with `usageEstimated: true`, `chargedInput`, `chargedOutput`, `estimatedUsd` and one `estimateReason` of `client_cancelled`, `usage_unreadable`, `unknown_model`, `unknown_limits` or `unknown_price`. An unbounded amount is null in the event and `unknown` on the span. Conversations sum these turns under `estimatedUsage`, separately from `usage`.

`gateway::caps::list` returns a `caps` array by label, without digests. Each entry has `period`, `timeZone`, `limits`, `resetsAt` (UTC), `pending`, `exhausted`, `measured` and `estimated`. Both totals have `requests`, `tokens` and `costUsd`. The estimated total also has counts in `byReason`. Limits use both totals together. Null means the corresponding allowance is exhausted because the amount is unknown. Agents are denied the list by default because it shows every client's label and spending.

**Key handling.** The door privately matches the full digest in `Authorization`, `x-api-key`, `x-goog-api-key` and the `key` and `auth_token` query parameters. Prefer headers to keep keys out of URLs. While any cap is configured, the door rejects ambiguous model requests and upgrades with HTTP 400, including key headers outside visible ASCII and space, repeated or malformed key query parameters, raw semicolons in those pairs and multiple distinct capped keys. A malformed name on an unrelated query parameter does not invalidate the caller’s key. Neither keys nor full digests appear in logs, events or traces. The short client identifier stays the same. Choose a non-sensitive label because admission failures log that label.

**State and recovery.** Each turn belongs to the day it started. The gateway keeps the current day in iii state under `gateway.caps`, with a separate identifier derived from the digest and time zone. Changing the label or limits preserves the tally. Changing the time zone selects a separate tally. Use persistent state to retain it across engine restarts.

If a tally row disappears while the gateway keeps running, new requests for that key get HTTP 503 until the row is restored or the next local midnight. Restarting the gateway while the row is missing reopens the key with an empty tally. Restore the row before restarting to retain that day's charges.

After draining connections, shutdown allows one second for HTTP handoffs, pricing and final writes together. Run one personal Gateway per cap store and stop it before starting its replacement. Each pending marker holds one request slot. On startup and before admitting a request, the Gateway settles the current day's markers that belong to no active turn. This also recovers a failed final write while the Gateway stays running. A settings refresh leaves active turns alone. If the tally cannot be read or the required update cannot be saved, that key gets HTTP 503, `cap_unavailable` and `Retry-After: 10`. The next admission retries recovery.

The Gateway tries to save the token charge before looking up prices and the priced charge before the final write. A failed preliminary save does not stop pricing or recording. The final write adds the final charge and removes the marker together. While running, the Gateway remembers the final charge or that the request was never forwarded. After a restart it uses the last saved charge. Both paths count a charge only if the marker is still present, so a lost reply cannot add it twice. The marker holds no request, answer, key or model name.

A marker with no saved charge, including one from an older version, counts as one estimated request under `usage_unreadable` with unknown tokens and cost. A provisional charge with complete token counts keeps those counts and leaves cost unknown. A provisional estimate can have unknown amounts under `client_cancelled` for a cancellation or `unknown_model` when usage is unreadable and the model lookup has yet to run. An unknown amount exhausts the corresponding token or cost allowance if configured, so that key gets HTTP 429 until reset. A request-only key can continue while it has requests left. A previous day's marker never spends today's allowance.

### The pool's limits for a client: `GET /v1/iii/limits`

The front door keeps `/v1/iii` and everything under it, in any letter case, for its own answers: it is matched before any relay or WebSocket upgrade, and nothing under it ever reaches the proxy. Only `GET /v1/iii/limits`, spelled in lowercase, is answered there; any other path or spelling under `/v1/iii` gets 404, any other method 405, and an upgrade 404.

- **Daily cap.** A capped key gets the same 404 as an unknown path unless its entry sets `showPoolLimits` to `true`. This applies to existing caps too. With access enabled, a successful read includes `cap` only for the verified caller’s capped key. It has the same [limits, measured and estimated totals](#daily-client-key-caps) as `gateway::caps::list`, without the label. Reading it spends no request slot, even when exhausted. If this tally is unavailable the door returns 503 with `Retry-After: 10`.
- **What it tells.** For the models the caller's key sees, `recovery` reports whether each is usable now (`available`, `exhausted` with the earliest known `resetsAt`, `unavailable` or `unknown`). The answer also gives `pool.available`, `pool.resetsAt` only when every visible model is exhausted, and whether every enabled account was read with its model list (`complete`). A model is `unknown` while an account that might serve it has no readable model list, or when a block has no time.
- **Display windows.** Windows are grouped by vendor, window and model scope. Known windows include Claude's `five_hour` and `seven_day` and Codex's `primary` and `secondary`, whose period comes from the reported duration when present. The door groups unknown windows by their original names in private, then numbers them across the answer in name order. Each gets a distinct positional id (`iii_other_1`, `iii_other_2`, …) and the label `Other`. The numbers are stable only while the set of unknown windows stays the same. They are for display only. Never use them as cross-snapshot identity or for purchasing, routing or team accounting.
- **What it does not tell.** The answer omits account labels, indices, emails, names, exact plans and session ids. It never identifies which accounts share a subscription. The native Codex fallback can reveal the plan class when the vendor omits the duration. A `primary` window is `monthly` on Free and Go plans and `session` on known paid plans.
- **Who can reach it.** The `reader` worker behind `web::fetch` cannot make this authenticated read: it forwards no caller headers, so it never carries a key, and by default its [address guard](https://github.com/JustYannicc/iii-workers/tree/main/workers/reader/src/guard.ts) also refuses loopback, private networks and tailnet addresses. Agents cannot direct `llm-router` here because it calls only configured model endpoints and [agent-guard denies `configuration::*` by default](https://github.com/JustYannicc/iii-workers/tree/main/workers/agent-guard/src/default-deny.json).
- **The key.** The caller uses the same client key as for model calls (`Authorization: Bearer …` or `x-api-key`). The door makes its own `GET /v1/models` request with just the caller's key and user agent to learn which models the key sees. A missing key gets 401 locally. If the proxy refuses the key (401 or 403), the door returns 401 and remembers the refusal for 10 seconds. If the proxy does not answer, the caller gets 503 with `Retry-After`. The door never caches a valid key, even when it already holds a fresh pool reading. It keeps only the key's SHA-256 in memory for refusals and rate limits and never logs, stores or traces the key.
- **Load limits.** The door allows 60 reads per key and 300 upstream key checks across all keys in any rolling minute. A client polling at the door's 30-second refresh interval makes just two reads a minute, so even five devices sharing one key use only 10 of its 60 reads and 10 of the door's 300 checks. Only the door's own key checks sent to `/v1/models` count against the shared cap. Either limit returns 429 with `Retry-After` in seconds. The shared cap is taken before a key is known to be valid, so anyone who can reach the door can spend it with made-up keys: a flood of distinct unknown keys can hold the limits read off for every caller for up to a minute. It guards the proxy's load, not the read's availability, and model calls are not affected.
- **Refused client keys.** At CLIProxyAPI commit [`bdfbde680ea9`](https://github.com/router-for-me/CLIProxyAPI/blob/bdfbde680ea9ab11d8d8565cf4dc451234caea05/internal/api/server_middleware.go#L506-L563), `accessAuthMiddleware` has no per-address failure count, so refused client keys on `/v1/models` do not trigger an address ban. The [failure counter](https://github.com/router-for-me/CLIProxyAPI/blob/bdfbde680ea9ab11d8d8565cf4dc451234caea05/internal/api/handlers/management/handler.go#L419-L466) applies only to management requests. Check the source of your version if it differs.
- **Freshness.** The figures come from the gateway's own management reading of the first instance (`auth-files` and `auth-files/models` per account, the reads `gateway::accounts::list` and `gateway::models::list` make), taken on its own timer: at most every 30 seconds, and only while some valid key asked in the last 5 minutes. A read never causes a management request; it only marks that a key asked. The first one after a quiet spell gets 503 with `Retry-After: 35` (the refresh interval and 5 seconds). The reading exists after the next scheduled refresh plus the time to list the accounts and read their model lists, and a failed read leaves none until the tick after; retry after 35 seconds if no reading is available. `observedAt` is when the proxy listed its accounts and `freshUntil` 90 seconds later; past it, or before any reading, the answer is 503 with `Retry-After`.
- **An estimate.** `usedPercent` is the share of the counted allowances used, with every allowance weighted the same: `weighting: "assumed_equal"`, an estimate a client labels as one or hides, never used for recovery or routing. It is null when any counted account has no figure for the window. Two accounts known to share a subscription count as one allowance. An account without a subscription identity counts as its own allowance only for this labelled estimate, which says nothing about independence for purchasing, team planning or routing. For a shared allowance, a strictly newer figure replaces the older one and an equal figure counts once; figures that disagree with no clear latest (the same, a missing or an unreadable time) withhold the figures and clocks they disagree on. `effectiveUsedPercent` counts a session as fully used while the same account's spent week (Claude's `seven_day`, a Codex week) blocks it, and `effectiveResetsAt` says when that capacity returns, omitted when any clock it rests on is missing or already past.
- **Out of scope.** Reset credit: there is no redeeming and no view of banked credits here.

### iii's own models through it

iii's `llm-router` takes each provider's address and key from its configuration entry (`default-llm-router` under Compose). Pointing iii's stock providers at the front door gives every agent on the engine, the harness included, the proxy's models, with no sign-in on the engine. One provider per family the proxy serves, each on the surface it speaks:

```json
{
  "id": "default-llm-router",
  "value": {
    "providers": {
      "anthropic": {
        "api_key": "secret://PROXY_CLIENT_KEY",
        "api_url": "http://127.0.0.1:8317/v1/messages"
      },
      "openai": {
        "api_key": "secret://PROXY_CLIENT_KEY",
        "api_url": "http://127.0.0.1:8317/v1/responses"
      },
      "xai": {
        "api_key": "secret://PROXY_CLIENT_KEY",
        "api_url": "http://127.0.0.1:8317/v1/chat/completions"
      }
    }
  }
}
```

`PROXY_CLIENT_KEY` is a client key of the proxy (one of its `api-keys`), stored in iii's `secrets` worker with `llm-router` as its consumer: the router resolves it for its providers. The proxy's `/v1/models` fills the router's catalog, so the console's setup lists the providers as connected. Each provider keeps its own family from that list: `provider-openai` the GPT chat models, `provider-xai` the Grok chat models (`provider-xai` must be running on the engine). `provider-anthropic` 1.3.8 takes every row it is given, and on its Anthropic surface CLIProxyAPI lists all of its models, the other vendors' under rewritten `claude-fable-5-dd-…` names; until iii-hq/workers#2109 is released the router shows those under `anthropic` too (they answer, under the wrong provider). The proxy answers token-count requests (`…/input_tokens`) with 404; the providers then count locally.

`provider-gemini` speaks Gemini's Interactions API, which the proxy has too: its `api_url` here is `http://127.0.0.1:8317/v1beta/interactions`. It finds its models beside it, at `/v1beta/models`.

A family with no stock provider of its own that can be pointed here (an OpenAI-compatible upstream configured in the proxy) is still reachable through the proxy's OpenAI surface: a provider that speaks Chat Completions, such as `provider-openrouter`, pointed at `…/v1/chat/completions`.

## Which management calls it makes

Reads: `GET /v0/management/auth-files` (every function but the sign-in ones), `/usage-statistics-enabled` and `/routing/strategy` (`gateway::status`), `/routing/strategy` and `GET /v8/management/config/routing/session-affinity` (applied shares), and `/auth-files/models?name=<account>` once per account (`gateway::models::list`). It reads [the usage feed](#usage-history) only through a management socket. It never calls `latest-version` or `api-call`, which make the proxy call out.

Writes: `PATCH /auth-files/status` (`set-enabled`), `DELETE /auth-files?name=<one file>` (`remove`; never `all`), `GET /<vendor>-auth-url?is_webui=true` (`sign-in::start`), `POST /oauth-callback` (`sign-in::finish`), `GET /get-auth-status?state=` (`sign-in::finish` and `::status`) and `DELETE /oauth-session?state=` (`sign-in::cancel`). Once a person applies the shares: `PATCH /auth-files/fields` with one account's `weight`, `PUT /routing/strategy`, and `PATCH` or `DELETE /v8/management/config/routing/session-affinity`.

## Permissions

The default policy in `agent-guard` allows reads and the pure `gateway::balance::shares` rule. The account list, usage drilldown and balancing explanation show account labels to agents and other workers. The Models page offers account changes and sign-in. The gateway's own policy denies agents access to internal functions, including `gateway::pool::mode`, `gateway::team::health`, `gateway::team::pool`, `gateway::team::tools`, `gateway::team::gauges` and `gateway::team::forecast`.

## Observability

A sign-in's input carries a one-time code, so the worker turns off the SDK's copies of function inputs and outputs in its traces (`III_DISABLE_TRACE_PAYLOADS`). A refusal's reason has file names, host paths, codes and email addresses removed before it is returned or logged.

Each read is one wide event under `gateway`: the instance's name and the accounts by label, with vendor, availability and percent used, or request counts. The address, the key and account emails are never on it. Effect's HTTP client also records one span per request in the engine's traces, with the URL; the account named in a models request is redacted there, and the Authorization header is never recorded.

When a balancing run fails, subsequent nudges wait 2 seconds before retrying. The delay doubles after each failure up to 5 minutes and clears after a successful run.

Each balancer run is one `gateway::balance::run` wide event: the trigger, each vendor's mode, each account's proposed weight and reason by gateway account label, and when it runs next. The proxy's file names go only to the proxy.

Each relayed turn is a `gateway::turn` wide event (`gateway.turn`, the facts above), and each conversation one `conversation` session event with the sums. The front door's record of a request is a trace of its own: iii's stock providers send no trace context with their requests (see [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md)), so a harness turn and its `gateway::turn` are two traces, matched by time and model. The harness's own trace carries the model and `gen_ai.usage.*` tokens as well.

## Restart proof

Run `pnpm --filter gateway test:restart` to relay a streamed response while this worktree's scratch engine restarts. The proof checks every event in order with none missing or repeated, calls `gateway::status` after reconnection, and verifies that exactly one connected worker named `gateway` is listed. It uses the pinned iii binary and stops the scratch engine when it finishes.

## PostgreSQL sampling check

Run `node workers/gateway/tests/postgres-sampling.ts` from the repository root with `SAMPLING_TEST_PORT` and `SAMPLING_TEST_PASSWORD` set for an empty disposable PostgreSQL instance on a random loopback port. It creates its own Watch alias input. With a test clock it checks that a slow capability read or a slow write transaction cannot record old service evidence as current: a disconnected account is dated when the reads began, evidence two minutes old or more is stored as an unavailable reading, and every case makes exactly one write attempt.
