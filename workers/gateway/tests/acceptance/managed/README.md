# Managed pool acceptance

Run one drill at a time from the repository root on macOS or Linux. Use the pinned Node and pnpm versions and run `pnpm install --frozen-lockfile`. You need Git, OpenSSL, Python 3.10 or later, lsof, ps, the [scratch engine prerequisites](../../../../../README.md) and native PostgreSQL 18 binaries including `initdb`, `pg_ctl` and `postgres`. Run as an unprivileged user. The first start may download the pinned engine and stock workers.

Set `PG_BIN` to the absolute PostgreSQL bin directory and `PROOF_EVIDENCE` to a private directory outside this checkout. For the personal drill only, set `CLI_PROXY_BIN` to an absolute CLIProxyAPI v8.1.29 server binary. Build it with `go install github.com/router-for-me/CLIProxyAPI/v8/cmd/server@v8.1.29` if needed.

```sh
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts up
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts d1
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts admin
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts d3
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts d4
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts grant
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts d5
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts d5b
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts drain
pnpm exec node workers/gateway/tests/acceptance/managed/run.ts renewal
```

## What each drill checks

| Command | Evidence |
| --- | --- |
| `up` | A device signs in, obtains a model key and sends one successful request recorded for its team. |
| `d1` | Two members, a transfer requiring a fresh sign-in, key revocation, a transfer during streaming and deactivation. Counts external identity requests separately from Access's local SQL reads. |
| `admin` | Each administrator route rejects a device session with 403 and records the refusal. A fresh administrator session for the same person can read policy. |
| `d3` | The ordinary Gateway starts twice with no team settings, before and after Pools starts. Compare five HTTP status codes, stable headers and raw response bodies byte for byte. Only date, trace and request identifiers are excluded from header comparison. Check database rows, events and spans for team data. |
| `d4` | Hold a stream on a slot, rotate through the vault socket, check traffic moves away and observe the journal before and after the backend write. Also hold past the drain deadline and kill the owner during a pending write to check recovery. |
| `grant` | Run Watch's grant migration before startup. Insert synthetic prepared attempts, check both accounts are held, release one and check that only that account serves. This tests routing against the stored feed. It does not redeem a grant. |
| `d5` | A 429 followed by success, failures before and after the first byte, a crash and redelivery. Count quota per consuming attempt, one final row per request and one Ledger row per delivery ID. |
| `d5b` | Expire a lease, then repeat with a paused owner. Require interruption, no chunks after observed takeover, one interrupted row with unknown usage and no replay. Measure delays from worker name conflicts separately. |
| `drain` | Advance only Ledger's retention clock in the disposable database across three full idle quarters. Observe the final seal on graceful shutdown and the successor's takeover record. Lease time stays real. |
| `renewal` | Kill the writer after a refresh claim and again during readback of a durable replacement. Check recovery, routing, scheduled readings and acknowledged Watch delivery across three generations. |

## Writer exits

Each drill packs the writer with `pnpm pack-worker pools`, unpacks the archive into its run folder and starts `dist/index.js` there, as an installed pool does. The writer checks its team accounts on a thread that has 900 ms from its start. From the TypeScript source that thread needs about a second of processor time only to load. The archive and `workers/pools/build` stay in the checkout, where git ignores them. The test preload supplies a synthetic Linux identity and peer decision through the existing startup arguments on a private socket. It requires the harness environment and the scratch engine. The worker starts its own watchdog, handles signals and launches its quota sampler without the preload. These drills do not exercise the container launcher, its grace periods or its restart policy.

Each explicit start gets the launcher’s first-launch record with a new `runSequence`, `launchOrdinal` zero and `previous` null. Its private `operator.json` must match both counters. The harness calls the [operator reader](../../../../../examples/pool-runtime/managed/signals.py) at readiness and on exit. With UID 10002 it runs the packaged CLI. Other native users run the same `check_writer` with the local effective UID. File ownership, modes, schema and freshness checks still apply. Proof of the packaged UID and CLI requires the hosted Linux harness.

| Writer | Required outcome |
| --- | --- |
| Normal stop, including both `drain` generations and final successors | Exit 0 after a requested stop, fresh matching snapshot, stop recorded and no recorded fault. A forced stop always fails. |
| Intentional crash in `d4`, `d5` or `renewal` | SIGKILL, no numeric code. The last snapshot must be fresh. The cause is unknown to the writer because it cannot publish after SIGKILL. |
| Expired lease in `d5b` | Exit 81 and a recorded `lease_lost` fault, even when cleanup finishes before the watchdog fires. |
| Frozen owner in `d5b` | Exit 82 on resume beyond the four-second freshness deadline. The last snapshot may be stale. No first fault was published while stopped. |
| Refused contender in `d5b` | Exit 1 with an engine namespace conflict and unchanged lease generation. Any snapshot must show no generation and no fault. |

## Interrupted renewal

The `renewal` drill uses the vault socket's refresh protocol with synthetic opaque records. One rotating issuer response is lost before commit. The next writer must retain the identity-only claim, refuse ordinary reads and routing for that slot, and leave its journal entry uncertain and unreconciled. A one-use readiness probe verifies the retained record. A lost response cannot be recovered from the claim.

On the other slot the backend pauses the read of the replacement after writing it. The writer dies before resolving the journal. The successor must recover the exact replacement and serve the slot without another exchange or write. The first scheduled sample after each restart must override healthy proxy input for the held slot with `needs_reconciliation`. Watch evaluates both samples with its real monitor and dispatcher and a local test receiver. Require one disconnect incident, one notice and one receipt. A receiver that loses its acknowledgement can see a retry and is outside this drill. Allow several minutes for real lease expiry and the minute schedule.

## Scope and results

Each command starts the repository's scratch engine in a fresh directory, uses the [Pools secrets override](../../../../pools/README.md) for stock secrets 0.2.6 with an in-memory backend, and creates a password-protected loopback database. The real Pools worker runs the router, vault, usage writer and Ledger ingestion. It calls the real Access worker with a local HTTPS issuer and synthetic SCIM provisioning. Managed requests enter the Pools socket directly. The ordinary Gateway handover and packaged Linux peer checks need separate verification.

The managed proxy, upstream services and egress status are fixtures. Only `d3` runs CLIProxyAPI, with a loopback upstream. These runs establish no vendor billing, cloud failover, real directory or network isolation guarantees. CI runs the small Vitest checks for the entry points, fixtures, canary scan and verdicts. The local drills additionally require native database tools, several worker processes, and a CLIProxyAPI binary for `d3`.

Each invocation writes `runs/<drill>-<timestamp>-<suffix>/receipt.json` and `SHA256SUMS` under the evidence directory. In that folder, run `shasum -a 256 -c SHA256SUMS`. When the drill itself waited for one of the steps in [`steps.json`](steps.json) and the wait ran out or its check failed, `waitedFor` in the receipt holds that step's name. On GitHub the run's summary page names it too. Starting the engine and PostgreSQL is not among them. Keep all run files private. They include synthetic configuration, logs, traces and table dumps. The harness stops its children and checks full-width process arguments for its run paths, including stopped processes. A missing or incomplete snapshot fails. This snapshot cannot detect later restarts or processes that changed their arguments.

Exit 0 means pass. Exit 1 means a failed assertion, setup, evidence or cleanup. Exit 3 means the only failure was the known worker name conflict after a frozen owner's lease expired. The harness continues measuring takeover to check stream safety independently. The first replacement registering without a conflict clears that failure automatically.
