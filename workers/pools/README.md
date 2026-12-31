# pools

This opt-in worker verifies team requests with Access, admits them against pool limits, routes them through CLIProxyAPI and delivers usage to Ledger. Pools accepts team traffic on a private Unix socket. The ordinary Gateway serves personal traffic only.

## Install

In the packaged release, read the [private host history](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/supervisor.md#read-the-private-host-history) for a failed launch. Check the writer refusal group and preserve existing history before setup or replacement.

[Install the managed release](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/release.md), verify the archive, run the packaged database commands and start the supervisor. Expect a ready generation with Gateway stopped.

For a managed installation, [prepare the PostgreSQL roles and tables](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/database.md) before starting any worker.

For a prepared Linux release, [start the private managed task](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/supervisor.md). The supervisor verifies recovery, binds Access to the live generation and starts Ledger and Watch before reporting ready.

With no Pools or team settings, the worker registers `pools::status` and reports `ready: false` with reason `stopped` without opening a socket or starting the team runtime. Partial configuration fails startup.

Serving team traffic requires a Linux host with `/usr/bin/python3` and Unix socket peer credentials. Run `pnpm install` at the repository root. Install the Access, Ledger and Events workers from this repository before starting Pools. Use a dedicated operating system account, a private PostgreSQL database for the pool and CLIProxyAPI.

Pools needs stock `secrets` **0.2.6** with a **worker backend** (`backend: { provider: worker, worker: <name> }`). The vault check reads each record's `backend` and requires an exclusive grant to `pools`. A plain `pnpm engine` starts `secrets` 0.2.4, so Pools cannot become ready.

Install and configure a vault worker that serves `<vault-worker>::secrets::put`, `<vault-worker>::secrets::get` and `<vault-worker>::secrets::delete`. This repository provides [`onepassword`](https://github.com/JustYannicc/iii-workers/tree/main/workers/onepassword). Replace `<vault-worker>` with the worker's name and `<dir>` with the directory containing the `secrets` master key file. Apply the override for this scratch engine before loading Pools.

```sh
pnpm engine --with '{"worker":"package://secrets","version":"0.2.6","config_override":{"backend":{"provider":"worker","worker":"<vault-worker>"},"key_file":"<dir>/master.key"}}'
```

`pnpm engine stop` removes the override. The next plain start uses the shared 0.2.4 pin again.

Give the Pools process its own `environment` in Compose. Include `POOLS_SOCKET`, `POOLS_PEER_UID`, `POOLS_PEER_GID` and the team variables under [Configuration](#configuration). Use strings for all values, including numeric IDs. Pass paths to secret files and keep their contents out of Compose.

The following commands load only the Pools bundle on a scratch engine whose dependencies are already running. Run them from the repository root with `POOLS_ENV_JSON` pointing to a private JSON file containing the environment object. Compose passes that object to the worker when it starts.

```sh
: "${POOLS_ENV_JSON:?path to the Pools environment JSON}"
bundle="$(pnpm pack-worker pools)"
dir="$(mktemp -d)"
mkdir "$dir/pools"
tar -xzf "$bundle" -C "$dir/pools"
pools_container() {
  node -e '
    const environment = JSON.parse(require("node:fs").readFileSync(process.env.POOLS_ENV_JSON, "utf8"));
    console.log(JSON.stringify({ worker: process.argv[1], environment }));
  ' "$1"
}
pnpm engine --with "$(pools_container "$dir/pools")"
```

The packaged worker requires Linux peer credentials. Before binding or registering, `requirePeerSupport()` checks that `/usr/bin/python3` can read `SO_PEERCRED`. Each new connection stays paused until `verifyPeer` confirms the Gateway's identity. A failure or timeout closes it. No environment switch enables unverified traffic. The isolated test entry under `tests/` accepts any peer and must stay out of a deployment.

## Quickstart

On a configured Linux host, check the worker's control response on the scratch engine. During startup you may see this response.

```sh
pnpm call pools::status '{}'
# { "protocol": 1, "ready": false, "reason": "starting" }
```

Once ready, the worker returns `{ "protocol": 1, "ready": true }`.

## Configuration

The machine supplies these values before the worker starts.

- Set `POOLS_SOCKET` to an unused absolute path in a directory only the worker can write. The socket is created with mode 0660 and removed on shutdown.
- Set `POOLS_PEER_UID` and `POOLS_PEER_GID` to the Gateway's decimal user and group ids. Use distinct dedicated non-root user ids and the same dedicated primary group with no other groups. See [unix-peer](https://github.com/JustYannicc/iii-workers/tree/main/packages/unix-peer) for socket directory permissions and mount requirements.
- Supply the pool files, sockets, origin, backend and limits in [the team configuration](https://github.com/JustYannicc/iii-workers/tree/main/workers/gateway/src/team/config.ts). Leave `POOL_LISTEN` and `GATEWAY_MODE` unset. `POOL_DRAIN_MS` defaults to 90000 and must be below 120000. It bounds both a vault swap's and a grant redemption's wait for live requests. See [vault recovery](https://github.com/JustYannicc/iii-workers/tree/main/workers/gateway/TEAM.md) before replacing a writer.
- Set `LEDGER_ZONE` on both Pools and Ledger to the same IANA name as Watch’s `policy.zone`.
- Keep trace payloads disabled.

## Private socket status

The configured Gateway peer can read `GET /internal/managed/status HTTP/1.1` on a fresh verified Unix connection. Send only `Host: localhost` and `Connection: close`, with no body or query. The socket's `GET /readyz` remains a code-only check.

An HTTP 200 carries the validated supervision run sequence and launch ordinal, the acquired lease generation and a fresh `pools::status` observation. A negative observation includes a reason. An incomplete identity gives an empty 503. No listener is a third possible outcome, including before lease recovery and after teardown. Treat either failure as unready. A positive observation can arrive after the reader's deadline, so discard late replies and poll again on a fresh connection. Pools still decides admission for each request.

## Offline restore

Use the [managed restore commands](https://github.com/JustYannicc/iii-workers/blob/main/packages/pool-restore/README.md#managed-restore-commands) from the repository checkout. Capture on the fenced source and check the isolated copy before starting any worker. Keep the recovery login and signing keys off runtime hosts. Hourly evidence cannot replace a restore cutoff.

## Recovery time

Use a [dedicated Pools listener](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/README.md#release-a-frozen-workers-name) on the same engine. Set its idle timeout to the lease duration or longer if healthy workers can go silent that long. The iii 0.28.0 default is 60000 ms. A frozen process can hold the `pools` name until that timer expires. A crash closes the connection immediately. In both cases, allow for the remaining PostgreSQL lease and replacement startup. Keep team traffic closed while Pools is unavailable.

The default lease is 30 seconds with renewal every five seconds. The shorter test settings (`POOL_LEASE_MS=6000`, `POOL_RENEW_MS=2000`) disable both minute sampling and hourly captures and fall outside the [proxy shutdown bounds](https://github.com/JustYannicc/iii-workers/blob/main/workers/gateway/TEAM.md#vault). Keep renewal at least five seconds for captures and the lease at least three times the renewal interval.

In a local mid-stream freeze test with the six-second lease and a matching idle timeout, the replacement acquired the next generation about 7.3 seconds after the pause, including a seven-second wait before starting it. With the default engine timeout the same test took 63 seconds and hit 14 `WORKER_NAMESPACE_CONFLICT` refusals. After a process kill, iii released the name in about 4 ms and the replacement was ready after 8.47 seconds, including a 7.5-second wait before launch.

These tests started replacements on fresh socket paths. The timeout does not start a replacement, remove stale sockets or restore traffic. Use a fresh task and socket volume, keep the previous owner fenced and check readiness before routing traffic. Allow extra time for scheduling, startup and recovery. Never replay an interrupted request.

## Idle account refresh

The managed writer starts [active inventory probes](https://github.com/JustYannicc/iii-workers/tree/main/examples/cliproxy#keeping-idle-accounts-signed-in) after vault activation and the first successful Ledger pass, then at second 35 of each UTC minute. The probe shares a pending inventory read with admission. It works with sampling and passive snapshots disabled. The packaged supervisor discards the writer's console output. Check `inventoryEvidence` in the private writer snapshot described in the release's `managed/README.md`. A regular sample cannot confirm a scheduled probe. The sampler and draft command read only the passive snapshot. No extra managed timer is needed.

A request held through a full drain in the final nine minutes of a credential may be interrupted once for renewal, even in an otherwise idle pool. A planned stop refuses new claims and waits for accepted rotations to commit. A claim still unresolved at the drain deadline or after lease loss may require [manual reconciliation](https://github.com/JustYannicc/iii-workers/tree/main/examples/cliproxy#when-a-renewal-fails).

## Weekly tool counts

Counting is off by default. With `POOL_TOOLS=enabled` the managed writer opens one collector under its pool lease. It serves uploads on the managed socket. Clients still need an entry point that forwards this route. The collector can lose open observations on restart. It never publishes its startup week and a replacement also skips the adjacent week and any later week protected by the calendar.

The writer checks closed weeks every minute and on a planned drain. Only [qualified action counts](https://github.com/JustYannicc/iii-workers/tree/main/packages/pools-tools#reading-a-report) enter the team outbox. A missing week and a withheld week look identical. Each `tool_week` delivery has a stable ID for its pool and Monday. Its bucket is the Tuesday close after the upload grace period. The writer excludes these deliveries from model counts and quarter certification.

The collector saves a release and queues it in one transaction. A prior delivery or Ledger receipt prevents it from saving a new version. Ledger records the week and removes the delivery in another. A replacement finishes pending deliveries even with collection turned off. Transient failures leave the original bytes queued. A conflicting release is discarded. Keep Ledger's original week and verify the signed cutoff. An unreadable envelope stays queued for inspection. Stop writers and empty the queue before downgrading to a writer that understands only turns.

For recovery, fence writers and pruning and verify [signed coverage including tool weeks](https://github.com/JustYannicc/iii-workers/tree/main/packages/pool-restore#verifying-telemetry-offline) before startup. This offline operator check is required. Startup does not enforce it automatically. The hourly captures below do not establish that coverage. Keep the database clock accurate. If the collector calendar is older, preserve Ledger's first release. If Ledger is older, leave missing weeks unavailable. Never backfill from a local report or a partial week. A rollback of both stores can lose the first publication. Hold recovery on a mismatch, including a signed week missing after expiry.

## Quota history and Health

For a packaged installation follow **Turn on minute sampling** in `managed/release.md` from the unpacked archive. Start with `--snapshot-only`, draft from the running Pools container with `managed/installed.py draft-inventory`, review the file and replace the task with `--sampling-inputs`. Check the next Watch heartbeat for `sampling: "not_configured"` and `mode: "snapshot_only"` after the writer confirms this choice. From the archive use `node commands/sampling-status.mjs "$TASK"` to distinguish a snapshot-only task from one recording regular readings. Service logs are disabled in the packaged installation.

For a custom installation set `POOL_PROXY_SNAPSHOT=1` on the proxy and let it complete its first observation round. The [managed writer probes idle accounts](#idle-account-refresh) automatically. Only active probes load cold slots, check service activation and refresh credentials. The sampler reads the passive snapshot. Then set `POOLS_EXPECTED_INVENTORY_FILE` on Pools to enable minute sampling. To deliberately run without a sampler, leave both sampler file settings unset and set `POOLS_SAMPLING_MODE=off` on Pools. Use `snapshot_only` while preparing a declaration from a running proxy. Either file setting makes captures expected, even if the sampler cannot start. An unset or unknown mode never suppresses a missing-capture alarm. Reserve one temporary writer connection during startup for the mode write. Install [Watch](https://github.com/JustYannicc/iii-workers/tree/main/workers/watch) and configure its monitor with `POOL_WATCH_CONFIG_FILE`, the same pool, lease owner and database. Use the managed PostgreSQL 18 roles and one database per pool. The writer and sampler must resolve their tables in `public`. Keep untrusted writers out of the schema.

1. Set `POOL_WATCH_ALIAS_FILE` for both processes to the same stable random 32-byte binary input. Use private, single-link alias copies owned by the process user. The launcher supplies mode 0400. Retain the bytes separately from database backups. Use absolute paths with canonical parent directories and separate files outside the capture directory, away from sockets and health reports.
2. Keep `POOL_RENEW_MS` at 5000 or higher. A shorter renewal window leaves sampling off with `renewal_too_short`, because a lease may be as short as three renewals and a capture only starts with five seconds left on it. Reserve one additional connection for the sampler.
3. [Initialize the database and finish the grants](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/database.md). The owner creates Watch history. Run `grant-sampling` with the writer login after routing starts. On Pools, mount a separate file containing the PostgreSQL URL for `pool_sampler` and set `POOLS_SAMPLER_DATABASE_URL_FILE` to its absolute path. Use mode 0600, one link, owned by the process user. Target the same database as `pool_writer`. Use `sslmode=verify-full` outside loopback tests. Keep `POOL_DATABASE_URL_FILE` set to the writer’s file.
4. Review and install the expected inventory below. Change it before or alongside an account, plan, bucket, model or restriction change. Restart Pools when changing its pinned accounts or file paths. It reopens the declaration each minute.

On startup the sampler takes a transaction lock with a random key. The running writer must see that lock in its own database before sampling begins. The sampler checks the existing history and alias scope under the lease. It uses one connection for its lifetime. A replacement repeats the check. If the writer pool is saturated during startup or reconnection, verification can time out and a minute can be missed. The sampler writes captures on its own connection. For each subscription snapshot it also asks the writer to check the journal for interrupted renewals. An unreconciled uncertain refresh overrides cached quota for that slot. If the writer cannot answer in time, subscription quota is unknown for that capture. A missing sampler file or failed check leaves sampling off. It never uses the writer login for captures.

### Draft and review the expected inventory

Keep every pinned slot in the draft. Pools measures `codex`, `claude` and `gemini-api`. Keep `google-ultra`, `meta` and `xai` slots with `"unsupported": true`, their models and restrictions, and no quota fields. Health lists their slot counts as **Not measured**. They contribute no balances, resets, paid or healthy counts, or incident observations. At least one measured model must be eligible. If the proxy and declaration disagree about support in either direction, the whole minute is unavailable.

This Gateway build serves personal traffic only and hides the team panels. Verify the stored readings directly as described below. The panel instructions apply to a Gateway with team support enabled.

For a managed pool, [stop and upgrade the whole set together](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/release.md#5-rehearse-replacement-and-rollback). Enable mixed inventory sampling only with compatible Gateway and Watch versions. An older Gateway rejects a Health response containing `unmeasured` with `UnexpectedTeamAnswer`. The panel shows “Couldn't read the pool's health.” and **Try again**. Routing and sampling continue.

For a separate Gateway rollback to a reader that rejects `unmeasured`, unset `POOLS_EXPECTED_INVENTORY_FILE`, restart Pools and wait at least 120 seconds after the last successful mixed reading. With sampling stopped and clocks synchronized, check the most recent regular timestamp in the private database. The query below should return no rows before rollback. It includes future timestamps. Keep the stored history intact.

```sql
SELECT at_ms FROM public.watch_readings
WHERE payload::jsonb->>'regular' = 'true'
  AND at_ms >= extract(epoch FROM clock_timestamp()) * 1000 - 120000
LIMIT 1;
```

On a team-enabled Gateway, also reload Models → Health in the updated console. Inspect the fresh response to `gateway::team::health {}`, which passes through the answer to `watch::status {}`. The panel does not poll. Only Gateway can call Watch directly, and `iii call` cannot make this console-only request. Confirm that `unmeasured` is absent, `asOf` is null and `providers` is empty. The panel then shows “No current reading of the pool.” A hidden panel, error or timeout cannot confirm the response.

A placeholder adds no forecast row. If Watch has a separate price for that provider, the forecast can already list it as **Learning** with zero measured accounts and no estimate. Those counts say nothing about the provider’s capacity.

From the source checkout, use the pinned Node version, the same `POOL_NAME`, `POOL_ACCOUNTS_FILE`, `POOL_PROXY_SOCKET` and `POOL_PROXY_KEY_FILE` as Pools and a private working directory for the draft. Supply the inclusive start and exclusive end as Unix milliseconds. Choose a short interval that covers the planned configuration. The maximum is 30 days so even an unchanged plan needs a monthly review.

```sh
umask 077
node workers/pools/scripts/draft-inventory.ts "$validFrom" "$validUntil" > "$draft"
```

Both the sampler and the draft command read only the passive `POST /snapshot` on the private proxy socket. They never fall back to an active probe. The source command prints a draft on stdout and each account's sources on stderr. The packaged launcher captures both streams and writes only the draft to the requested private file. It never installs or renews anything. Check every model, restriction, bucket, sharing arrangement and optional Claude window against the actual plans. A missing subscription window can prevent drafting. Never use the installed path for redirection. After review, place the file in the destination directory and rename it atomically over `POOLS_EXPECTED_INVENTORY_FILE`. Use a regular file owned by Pools, mode 0600, one link, at most 1 MiB. Preserve the draft's JSON encoding. Extra fields and duplicate keys fail.

The declaration records expected topology, not a balance observation. It names the schema `pool-expected-inventory-v1`, pool, `validFrom`, `validUntil` and all accounts. Pools checks the current generation and policy on every capture. A policy edit alone needs no new declaration. The proxy still supplies actual balances. **If the operator and proxy agree on the same wrong topology, sampling cannot detect it before expiry.** A declaration cannot prove a reported balance is truthful. Watch's optional metered forecast file serves a separate purpose.

### Check the sampler

Keep the default `POOL_MAX_AGE_MS=120000`. A shorter limit can show a slot as unknown between active reads and healthy again when a request refreshes the proxy. Make sure the scheduled active probe finishes in time for snapshot publication before sampling. Evidence must fit the age limit at capture and remain under two minutes old at the quarter close.

Look for a new regular row each minute. From the private database run `SELECT to_timestamp(at_ms / 1000.0), payload::jsonb->>'unavailable' AS unavailable FROM watch_readings WHERE payload::jsonb->>'regular' = 'true' ORDER BY at_ms DESC LIMIT 3`. A successful reading has no true unavailable flag. On a team-enabled Gateway, check the provider list in Models → Health. Watch confirms levels at quarter closes. A missing close can leave a level unknown. After 120 seconds without a successful sample, `watch::status` returns no providers and a null `asOf`. Older readings never count as fresh.

Pools ends the sampler thread if startup or an active capture takes over 30 seconds, even when the database socket stays open without answering. Between captures it allows 90 seconds for the next tick to start. A stopped child is eligible for replacement after 15 seconds while the owner remains fresh. The replacement verifies its login again and waits for a future minute. Check the latest rows because the write may have committed. Pools never adds a second row for an uncertain minute. A missing minute and a failed reading follow the same 120-second heartbeat rule.

The sampler starts one second after each UTC minute boundary. A Gemini minute window that has already reset when the router checks the snapshot costs one missing capture for the whole pool. A synthetic mixed pool recorded 30 of 30 scheduled captures with no expired windows. The proxy republishes its snapshot each second. If a read fails, the monitor treats the gap like a missed tick while the last measured regular capture is less than 120 seconds old. It never credits a capture twice.

A slot in a swap, refresh or drain can temporarily count as unhealthy. A fresh unavailable or disconnected slot stays in the paid count. It no longer contributes to the healthy count unless another route for it is connected. Other slots keep their own times. Watch uses each disconnected or unreadable slot’s actual evidence time for incident evaluation. An observation at least 120 seconds old cannot establish a new disconnection. With a fresh round, recovery is automatic. A settled charge can legitimately move a level when actual spendable capacity crosses a threshold.

The packaged release discards `quotaSampling` and `quotaPolicy` messages. Check regular rows with `node commands/sampling-status.mjs "$TASK"` and Watch health in `watch-observer` at `/health/watch.json`. For startup failures, timeouts and restarts, [read the writer snapshot](https://github.com/JustYannicc/iii-workers/tree/main/examples/pool-runtime/managed#read-the-writer-with-service-logs-off). Check both login roles, their database targets, file permissions and the connection budget. A disabled snapshot, an incomplete first round or a response over 8 MiB all give the same empty 503. Missing, future or expired capability timestamps make the minute unavailable. Pools never substitutes the time it received the response.

Before the first observation, the proxy can report an unavailable slot with time zero, no connection and no subscription balances. The sampler keeps it in the paid count with unknown health until evidence arrives. Drafting still requires an observation. A connected subscription account with stale balances, an already reset window or a quota timeout stays connected but loses its windows and its place in the healthy count. Either case can raise a readings alert, except when a limit of the account [ended after its last answer](https://github.com/JustYannicc/iii-workers/blob/main/workers/watch/README.md). Neither establishes a disconnect or advances incident recovery. Fresh peers keep their readings.

Review the declaration before expiry. Check dates, permissions, proxy reachability and agreement with the reviewed inventory. A missing capability, a changed restriction, an incomplete response or a changed bucket records an unavailable minute until corrected. Verify that the sampler can lock the policy audit table through ownership or MAINTAIN.

Check lease renewal, the search path, table names, permissions and the original alias input. The sampler skips a minute with less than five seconds left on the lease. Restore matching tables together if damaged. Never delete the scope to force a fresh start. If a write is uncertain, check the lease and database and let the next minute run. Never replay the write. Sampling failure does not withdraw model readiness.

## Optional hourly captures

The packaged launcher does not provision the hourly issuer or handoff directory. Hourly reads are off by default. No engine call can arm the issuer. It runs only in the managed Pools process. It signs Ledger's usage projection, including delivery, quarter and price digests. It does not include tool weeks.

### Set up once

1. Use the managed installation’s dedicated PostgreSQL 18 database for this pool. Keep the tables in `public`, with the same search path for Pools and Ledger. Require durable commits and synchronized clocks. Pools needs full visibility of the usage tables and read access to [Ledger's evidence table](https://github.com/JustYannicc/iii-workers/blob/main/workers/ledger/README.md#signed-captures). Keep `POOL_RENEW_MS` at 5000 or higher.
2. Give only Pools the Ed25519 private key for this pool. Set `POOLS_CAPTURE_KEY_FILE` to its absolute path, a regular PKCS#8 DER file owned by the worker and readable only by it (mode 0600). Keep it outside database backups. Pin the matching public key independently in Ledger and the hourly reader as lowercase SPKI DER hex. Follow Ledger's signed capture instructions, including the maximum age.
3. Set `LEDGER_COVERAGE_FIRST_BUCKET` to the first fully covered UTC quarter in Unix milliseconds. Set `LEDGER_INTERVAL_DAYS` to the retention period (30 to 366, default 181). Match both settings in Ledger. A missing seal anywhere in that retained range prevents a capture.
4. Set `POOLS_CAPTURE_DIR` to an absolute, empty directory owned by Pools (mode 0700) on a filesystem supporting hard links. Restrict it to the operator and this process. Use canonical absolute paths for both settings, with no symlinks or parent steps. Supplying just one fails managed startup. Use a responsive local filesystem with trusted parent directories. Blocking file operations can delay lease renewal. Keep health reports and sockets outside it and separate from the key. Supply `POOLS_CAPTURE_PREDECESSOR` from the operator's record of the last published cutoff id. Use `initial` only when explicitly starting a new history. For a replacement, withdraw the old issuer's access and clear the reader before starting. Reconcile outstanding attempts first. Never restore authority from the directory or database.

### Each hour

1. **Waiting.** Find `challenge` in the subdirectory named for the next UTC hour's start in Unix milliseconds. Verify the pool scope, generation, hour and previous id against your record. The challenge includes a fresh random authorization and a proposed cutoff id. Neither authorizes a read. No challenge means the issuer is off or requires attention.
2. **Arm once.** Clear the hourly reader's configured value. Copy `challenge` unchanged to `arm` in the same directory with the worker as owner and mode 0600. Finish before five minutes past the target hour. The delay allows one minute for settlement and four for flushing and sealing. Longer requests can still leave a quarter open. The issuer uses the actual snapshot time.
3. **Skipped.** A missing or invalid acknowledgement, busy fence or incomplete quarter produces `skipped` before reservation. Wait for the next challenge. Each hour needs its own acknowledgement, without restarting Pools.
4. **Published.** Only `pin` is the result. Copy its entire JSON value, including the cutoff id, capture time and signature, into the hourly host's protected configuration. Record the cutoff id as the new predecessor. It identifies the exact signed capture confirmed in Ledger. A new UTC hour invalidates the old pin even if it still meets the age limit. Without the copy, hourly usage stays off.
5. **Halted.** A `pending` file without a pin can mean the insert committed but its answer was lost. A failure after reservation writes `halted` and stops new challenges. Keep the reader clear. If both `halted` and `pin` exist, publication is uncertain. Do not copy or reset it. Reconcile the visible pin and replace the issuer with the confirmed predecessor. Otherwise reconcile that id with Ledger, retire the unpublished attempt, then write only its 64 lowercase hex digits, without a newline, to an owner-only `reset` file in that hour's directory. Pools checks once a minute. Reset never publishes or retries the old id. The next challenge still requires a fresh acknowledgement. If the process stopped or a file write failed, reconcile before replacing it. A restart can leave a gap in quarter and day coverage.

The host supplies its configured JSON to `operatorReader` from `pools/pin`. Use `withLatest` to load only that id and run Ledger's coverage and digest checks on the same evidence. It verifies the signed pin and capture and rechecks the reader's revision before returning. A missing, changed, invalid or expired value gives `HourlyUnavailable`. The directory is for manual handoff only. Keep the operator's record outside task and database restores. Remove old hour directories after reconciliation.

## Identity routes

Only the receiving side of the handover is active. The ordinary Gateway does not forward model, identity or administration requests to Pools. For identity and administration, Pools uses the route table in [managed-contract](https://github.com/JustYannicc/iii-workers/tree/main/packages/managed-contract/src/routes.ts). On its private socket it checks the exact request target, `POST`, one `Content-Type: application/json`, one `Content-Length` within the row's limit, no `Transfer-Encoding`, `Upgrade`, `Cookie`, `Origin`, `Sec-Fetch-Site` or `X-Api-Key`, and the row's bearer rule. Any other method, and any upgrade, is an empty 404. It answers one request per connection and closes it. While the worker drains or after it stops, every served row answers `503`.

- Device sign-in (`/access/v1/device/start`, `/access/v1/device/poll`), keys (`/access/v1/keys/issue`, `/access/v1/keys/rotate`), `/access/v1/logout` and administrator sign-in (`/access/v1/admin/start`, `/access/v1/admin/complete`) go once through Access's owner-bound exchange. Pools passes on a successful JSON object or one of the row's fixed refusals. It returns `503 {"error":"managed_unavailable"}` if the request never reached Access or Access explicitly returned `503 {"error":"unavailable"}`. An unexpected reply after handoff gives `502 {"error":"outcome_unknown"}`. An administrator sign-in code may already be spent even if no session was issued. Never resubmit it.
- `/access/v1/device/start` also has a worker-wide limit of 120 a minute, answering 429. A forwarding Gateway must enforce per-peer limits, connection caps and the failed-verification limit.
- Administrator rows need a session from administrator sign-in (`/access/v1/admin/complete`), at most 15 minutes old. The worker verifies the session with Access, reads the body, verifies the session again, then acts. A device session gets `403 {"error":"access_denied"}`, and a session that does not verify gets `401`. Nothing reaches Access's key administration or the router before both checks pass.
  - `/access/v1/keys/list` `{offset}` and `/access/v1/keys/revoke` `{credential}` go to Access's key administration, which checks the session again and records both in `access_audit`. A key that does not exist is `404 {"error":"key_missing"}`.
  - `/pool/v1/models/policy` `{}` answers `{revision, models: [{provider, model, enabled}]}` for the models the administrator is entitled to, with no account names.
  - `/pool/v1/models/set-enabled` `{provider, model, enabled, revision}` checks inventory before writing and answers `{revision}`. An increment confirms a change. The same revision means the setting already matched. If inventory fails or takes too long, `503 managed_unavailable` means no change. If the commit is unconfirmed, check `pools admin models --url <same-origin>` and the audit log before deciding what to do. A stale revision or a missing update target is `409 {"error":"conflict"}`, and a pair the administrator cannot set is `400 {"error":"model_unavailable"}`.
  - `/pool/v1/sign-in/start` `{account}` and `/pool/v1/sign-in/complete` `{account, callback}` connect a pool account through Proxy, which keeps PKCE, the state and the provider exchange. Proxy never receives the session: it gets a binding derived from it under a key the worker makes when it starts, so both steps must come from the same administrator session and the same worker run. If Pools restarts while Proxy stays up, an unexpired start still holds the slot for the rest of its five minutes. A new `start` answers `409 {"error":"blocked"}` and status says `pending`. Restarting Proxy discards the pending start. `start` answers `{url}`, the provider's authorization link. `complete` takes only the provider's exact loopback callback. A 200 confirms storage. A fresh inventory read can confirm connectivity for up to one second if time remains for the audit and reply. When confirmed, the answer is `{"connected":true}`. Otherwise the answer is `{"connected":false,"confirmation":{"written":true,"check":"/pool/v1/sign-in/status"}}`. The optional `confirmation` field gives the status path. The CLI accepts the older `{"connected":false}` too. Either stored result exits 0 after successful logout. Run `pools admin status <account> --url <same-origin>` to check connectivity. If that read returns 503, repeat only the read. Never resubmit a callback. Both steps take only a slot the deployment signs in, with its provider from the deployment's own slot list. A step Proxy refused without writing anything is `409 {"error":"blocked"}`. A step that may have written is `502 {"error":"outcome_unknown"}`: read the status before anything else.
  - `/pool/v1/accounts/disconnect` `{account}` takes one configured subscription out of the pool. Run `pools admin disconnect <account> --url <same-origin>`. It stops routing to the account, ends its running requests and clears its stored credential to an empty marker. `{"state":"disconnected"}` confirms the credential is absent. An already disconnected slot needs no new [administrator audit row](#administrator-audit). `{"state":"disconnecting"}` means routing stopped and the clear is unconfirmed. A managed `409 {"error":"blocked"}` means this attempt changed nothing. The HTTPS entry point must pass the writer's replies through unchanged and must never generate managed error replies itself. Treat every 5xx, unexpected reply or lost response as unconfirmed. Check status, the slot's `account.retire` row in `pool_account_audit` and `accounts.disconnect` in `pool_admin_audit`. Repeating the same disconnect is safe before any new sign-in. Wait for `admin_disconnected` before signing in again. The slot stays configured. Revoke provider sessions separately.
  - `/pool/v1/sign-in/status` `{account}` answers `{state}` for one slot the deployment signs in:
    - `disconnecting`: an administrator disconnect stopped routing and its clear is not confirmed yet. Run the disconnect again.
    - `admin_disconnected`: an administrator disconnected the account. It stays out until a fresh sign-in. Watch raises no alarm for it.
    - `uncertain`: the account journal holds an unreconciled uncertain outcome. Disconnect the account, then sign it in again. If the disconnect does not complete, follow [the reconciliation steps](https://github.com/JustYannicc/iii-workers/tree/main/workers/gateway/TEAM.md#reconciling-a-held-slot).
    - `pending`: the journal holds an entry with no outcome yet, or Proxy holds a pending sign-in or a running credential change. With `"reason":"secret_store"` a renewed sign-in waits for the secret store. Leave the account alone then.
    - `connected`: the latest sign-in outcome is applied and Proxy shows the slot connected now.
    - `disconnected`: otherwise.

    It names no address, credential, provider account or other slot.
- `/access/v1/tools` takes a JSON array of counters up to 16 KiB. It answers 404 when counting is off. The writer verifies a tools-only key, reserves the affected weeks, then asks Access to consume the key once. Only the identity and directory evidence returned by that last step count. A `204` means the batch was accepted. It does not promise publication. An invalid batch can use up the key. Never retry an upload, including after a timeout or a `502` with `outcome_unknown`.

### If the CLI times out during a change

A database fault can leave Pools waiting for PostgreSQL to finish a commit or rollback after the CLI stops waiting. The managed writer allows five seconds to acquire a connection and five seconds to connect. It sets a 12-second lock timeout, a 15-second statement timeout and a 20-second idle-in-transaction timeout. The client closes a socket after 16 seconds of silence. These limits do not set a deadline for the whole transaction or prove that it rolled back.

The CLI exits with code 1 if it times out waiting for a reply. It attempts logout before showing the error.

- For a model change, the 15-second timeout produces `Policy change unconfirmed.` Run `pools admin models --url <same-origin>` and compare the revision and settings with the private audit log before making another change.
- For a disconnect, the 160-second timeout, longer than the route's own 150 seconds, produces `Disconnect unconfirmed.` Repeating the same disconnect is safe before any new sign-in. Do not sign the account in again until status reads `admin_disconnected`.
- For sign-in completion, the 30-second timeout produces `Account connection unconfirmed.` Run `pools admin status <account> --url <same-origin>` and compare the slot state with the private audit log. Status alone cannot identify which sign-in succeeded. Never resubmit the callback.
- For sign-in start, Proxy may already hold the slot when the reply is lost. If the administrator audit fails after Proxy starts sign-in, Pools withholds the link and returns `502 outcome_unknown`. Check status and wait up to five minutes for expiry. A new administrator session gets `409 blocked` while that start is pending.

A slow inventory check alone has a different outcome. A model change stops before writing if inventory takes too long. After a confirmed sign-in write, Pools waits at most one second for inventory. If the CLI says `Sign-in stored.`, retry only the status read.

### Administrator audit

`pool_admin_audit` records administrator steps in the pool's database, beside the route state. Each row holds the pool, the Access caller id, the action, the account slot where the step names one, the outcome (`ok`, `refused`, `blocked` or `uncertain`) and the time. It holds no session, key, request body, URL or token.

- The worker's own database role creates the table on its first administrator step and writes it under the pool lease. No other role needs access to it.
- A row is written after the second session check, with the step's outcome. A session that verified but was refused gets a `refused` row, on the administrator rows that write rows as well as the rest.
  - Reads (`models.read`, `sign-in.status`) and refusals are recorded. Sign-in rows name their account slot.
  - A confirmed key list or revocation is recorded by Access instead.
  - A model change that took effect is recorded by the router in `gateway_policy_audit`.
  - A completed disconnect (`accounts.disconnect`, `ok`) is written by the account journal in the transaction that confirms the clear, under the administrator who started it. An attempt answered `disconnecting`, or whose outcome was unknown, leaves an `uncertain` row under its caller first, so a disconnect repeated after a lost or incomplete answer reads `uncertain` then `ok` for the same slot. A call that finishes a disconnect another administrator started also writes `ok`, under its own caller, unless that row cannot be written, in which case the answer is 502 and only the journal row records the completion: the journal's `ok` row names who started the disconnect and the gate's names who completed it. A repeat that finds the account already disconnected changes nothing and writes no row.
- If the row cannot be written, the worker withholds the answer. It answers `503`, or `502` when the step applied or may have applied (a stored credential included).
- Restore it with the other pool tables, from the same backup. It is an audit trail: nothing reads it at runtime. An operator reads it with `access_audit` and `gateway_policy_audit` to see what administrators did in a window.

Use the identity or administrator response and the private audit journals. Tool uploads leave no request log, including on refusal.

### Check delivery to Events

After recovery the managed worker delivers pending changes independently of requests and hourly captures. The signed engine log carries only an administration marker, operation, outcome, delivery UUID and database time. Search covers `account.enroll`, `account.sign_in` (credential replacement), `account.retire`, `model.enable`, `model.disable` and `key.revoke`. Reads, administrator login, refusals and routine refreshes stay out. Use the private journals for identities and targets.

- Run Events with `EVENTS_MODE=admin-only` and a private `EVENTS_DATA_DIR`. On Pools and Events set `EVENTS_ADMIN_KEY_FILE` to matching private files (mode 0400 or 0600) containing 32 random bytes as 64 lowercase hex digits. Keep trace payloads off, restrict the engine and logs to administrators and deny agents Events access.
- Allow two extra PostgreSQL connections. Provision one private `events_admin_outbox` per pool. Verify that Access and Pools resolve it to the same underlying table before startup. Pools cannot check Access’s database search path. If they see different queues, a healthy Pools sample can miss key revocations. Producers need INSERT on `operation` and `outcome`. Pools also needs SELECT and DELETE on the table, UPDATE on `attempts` and `retry_at`, and its usual lease permissions. Set `POOL_AUDIT_HEALTH` to a dedicated absolute path in a private directory per generation.
- After a change, check the operation and time in Events. For example, run `iii call events::search where='[{"field":"operation","equals":"key.revoke"}]'`. An engine log acknowledgement alone leaves the row pending. Only an exact search match permits deletion. Delivery retries back off up to five minutes per row. Later changes can arrive first. Search orders by event time.
- Watch the mode 0600 file independently of Events. It contains only `checkedAt` (Unix milliseconds) and `healthy`. Pools samples on startup and waits 30 seconds between checks. A failed read, a missing delivery privilege, two attempts on a pending row or a row older than one minute gives `healthy: false`. Alarm on that value and on missing, malformed, future or stale readings (older than 90 seconds). Delivery trouble does not close admission.
- After an outage, restore Events, check recording, key agreement and field retention, then confirm fresh healthy samples and the expected search results. A healthy sample can still have recent pending work. Check `SELECT count(*) FROM events_admin_outbox` for a complete drain. Never clear the table or replay an action. The replacement resumes unconfirmed deliveries. A new index does not restore previously confirmed history. Back up the private journals and outbox together. To preserve search history, also back up the engine’s persistent Events data, including the index and its WAL. Rotating the signing key alone leaves retained hits in the existing index.

## Functions

`pools::status` takes an empty object and returns `{ protocol: 1, ready, reason? }`. The reasons are `starting`, `access_unavailable`, `ledger_unavailable`, `busy`, `draining` and `stopped`. A worker with no configuration also reports `stopped`. A ready answer cannot authorize a request. Each request needs a fresh Access verdict.

## Permissions

`pools::status` is denied to agents. Apply the same rule at the deployment's approval gate.

## Observability

Administrators can check the private `pools::status` wide event in the engine logs for `pools.claudeFallbackObserved: true`. A Claude request reached the provider as a last resort during this writer run. The provider may have refused it. The writer records this only when the proxy returns 200 or 429 for that attempt. A stream can still fail after it starts.

The field appears on the next and later status events until the writer restarts. The status reply and health files omit it. A missing field means no confirmation. A lost response, a restart before the next status read or an older writer can leave no record. Restrict engine and log access to administrators. Comparing successive events can narrow down when someone used the pool.

The status event carries readiness and a closed reason. An unresolved dispatch stops the owner. In the packaged release, check `firstFault` with `python3 -IBS managed/signals.py --writer-health "$TASK/pools-health"` from the release directory. A forced exit or failed publication can leave the phase unknown. The replacement recovers unfinished usage and quarantines uncertain vault writes.
