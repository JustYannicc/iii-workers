# Separate a managed worker from Gateway on Linux

This optional **Docker Compose** overlay runs the managed worker (`pools`) under a dedicated UID. Gateway and the worker connect to one iii engine. The private Unix socket carries the application stream. The existing Gateway endpoint stays in place. No second public listener or authentication protocol is needed.

This is a layout and connector example. The ordinary Gateway must support managed mode before it can hand off a request. It requires a compatible ordinary Gateway and managed worker. The personal-only Gateway rejects `GATEWAY_MODE=managed`. The two-container Fargate example in the parent directory launches Gateway as the engine user. It cannot use this overlay. Do not add the socket to that container or either proxy volume.

## Pack and start a release

[Build or install the managed release](release.md). Verify its digest, initialize the database with the packaged commands and run the supervisor. Expect a verified generation with Gateway stopped by default. The installed [supervised Gateway profile](release.md#opt-in-to-a-supervised-gateway) adds a seventh service on the trusted pool engine. With that profile, `--console` also publishes a [restricted port for iii's console](release.md#publish-the-console-port). With or without it, `--provisioning` publishes the [port a directory uses to manage people and teams](release.md#publish-the-provisioning-port). The release guide includes replacement and rollback.

For a running release, follow [Observe and stop](supervisor.md#4-observe-and-stop). The independent readers see the private health files. In the Pools reader, also check `/health/usage.json`. Alarm if it is missing, malformed, dated in the future, more than 90 seconds old by `checkedAt` (Unix milliseconds), or reports `expiredPending: true`. That flag stays set for the generation once the writer observes expired pending usage. Check delivery receipts and coverage across replacements. Never replay expired deliveries.

For a failed start, check the [private host history](supervisor.md#read-the-private-host-history). A writer can refuse its configuration before publishing a snapshot.

To hear about a dead, blocked, unhealthy or recovered pool, set up the [outside reader](outside-reader.md).

## Read the writer with service logs off

From the installed release directory, run this as the host administrator. Use the absolute task path passed to the supervisor.

```sh
python3 -IBS managed/signals.py --writer-health "$TASK/pools-health"
```

The Pools reader can run the same script with `--writer-health /health` if its image includes the script and Python 3.10 or newer. The launcher sets `POOLS_OPERATOR_HEALTH` to `/run/pool/state/operator.json` for Pools alone. The reader sees `/health/operator.json` read-only. Keep both the file and the checker's single JSON line private. This file is for the operator. Do not mount it in Watch or use it to pass state between services.

Poll every five seconds from writer startup through verified exit. Monitor the poller independently. Allow 30 seconds for the first file. Alarm on a nonzero exit, no reply, a falling sequence or a generation that disagrees with the supervisor once acquired. Exit 1 includes missing, unreadable, invalid, future or over-30-second-old snapshots. Exit 2 means incorrect arguments. Exit 0 means the snapshot is recent. Check readiness, audit, usage and Watch separately. After exit, keep the last valid snapshot as history even when stale.

Times are Unix milliseconds. Compare counts within one launch only. For a state, `current` marks the latest result, `lastAt` its last transition, `observedAt` its last observation and `count` the number of times the writer entered it. For an event, `current` is false and the count increases on each occurrence. A count can increase between polls even if the state has already cleared. Unknown launch counters or generation appear as null.

Check the sampling mode separately from the most recent progress and capture. The writer reports `sampling_off`, `sampling_snapshot_only` or `sampling_expected` only after confirming that mode for its lease generation. No mode or `sampling_mode_unconfirmed` means unknown. Check the launch settings, [owner initialization](database.md) and database connectivity. The pool can still serve. Watch expects captures until it verifies an inactive mode from the database.

- `sampler_starting` marks an attempt. `sampler_started` and `sampler_restarted` count the first verified wait for the first child and each replacement. Check for `sampler_waiting`, `sampler_sampling` and new regular rows. After `sampler_spawn_failed` or `sampler_thread_stopped`, check resources and whether a replacement starts. Allow at least 15 seconds and a fresh lease.
- `sampler_startup_timeout` means no initial wait within 30 seconds. `sampler_tick_timeout` means no progress for 90 seconds while waiting. `sampler_capture_timeout` means the active capture exceeded 30 seconds. Check the last regular rows. Never replay a capture after a timeout or `capture_unconfirmed`.
- For `database_unavailable` or `database_mismatch`, check the sampler login file, connection budget and whether the writer and sampler reach the same database. A failed check alone cannot prove the databases differ. For `schema_invalid` or `history_unavailable`, check the public schema, grants, original alias key and Watch tables. For `lease_short` check renewals. Custom installations need at least 5000 ms between renewals to avoid `renewal_too_short`.
- Check declaration dates and contents on `expires_soon`, `expired`, `not_yet_valid` or `invalid`. A `current` declaration can still disagree with inventory. For `snapshot_not_ready` or `snapshot_disabled_or_unavailable` check proxy snapshot enablement, first inventory round and size. The latter follows three consecutive unavailable snapshot responses.
- For `quota_policy_permission_denied`, run `grant-sampling` as `pool_writer` to restore `MAINTAIN` on `gateway_policy_audit` for `pool_sampler`. The next successful policy lock changes that state to `quota_policy_authorized`. An unavailable reading can coexist with either state. Check declaration agreement and proxy evidence on `inventory_unavailable`. It also appears while a single subscription reports other limits than its declaration names. History then leaves out only that account and the keys that share it. Review its limits and replace the declaration. Compare `recorded` and its observation time with the [regular history check](release.md#turn-on-minute-sampling). A fresh writer snapshot alone cannot establish a fresh capture.

The provider-specific reconciliation rows are reserved for the writer's account recovery checks.

- Check `inventoryEvidence` after readiness. `available` means the scheduled active inventory read succeeded, even if some slots are unhealthy. `unavailable` means the read failed. Check the proxy and its private connection. `skipped` means a missed window or refused start. Check the writer and scheduling. `missing` means no result. The age measures the latest observation, including a skip. Alarm on `overdue` after the first 120 seconds of readiness. Only a completed read resets that deadline. A fresh snapshot says nothing about quota sampling.
- On startup, `tracking_refused_progress`, `tracking_refused_ranges`, `tracking_refused_admissions` and `tracking_refused_losses` identify respectively `gateway_usage_progress`, `gateway_usage_ranges`, `gateway_usage_admissions` and `ledger_usage_losses`. Check the named table and restore missing history before setup. Read the tracking mode on the private Pools status event.
- `usage_coverage_gap` warns that a takeover can leave quarters unsealed even when idle. Check coverage independently. The warning can precede the journal commit. For `tool_week_conflict`, preserve Ledger's existing week and verify the signed recovery cut. For `drain_abandon_failed`, inspect outstanding account holds in the private journal after recovery. A cleanup failure alone cannot tell you whether a hold remains.
- A refused request can stay without a record: if more than 4,096 wait for the database, if its quarter was closed already, if nobody could tell its model, or if a stop could not write it any more. The caller got the refusal all the same. The writer prints how many as `denial_record_failed`, but this package discards what the writer prints, so **nobody sees that number here.** What stays is that a quarter in which such usage is missing gets no seal and so counts as incomplete.
- `firstFault` records the first terminal cause reported by the writer. For unresolved writes, the code identifies the phase. `admission_unknown` and `retry_unknown` mean a write may have committed. `settlement_failed` means settlement failed. During a database outage, such as a restart, the writer repeats the write every 250 ms and finds out whether an earlier attempt was saved. It stops once the phase runs out of time after 15 seconds, or earlier if a lost session keeps the row locked for 12 seconds. The record of a failed second choice stops it at once if its COMMIT got no answer. The record of a refused request never does: it is written later, together with others. `admission_deadline`, `retry_deadline` and `settlement_deadline` name the phase that ran out of time. Keep traffic closed and reconcile before replacement. Never replay a request on this evidence.
- During a stop, `writer_defect` can mean the writer could not confirm that PostgreSQL committed the lease release. A rollback can leave the lease active. A lost reply can hide a successful commit. Keep admission closed and verify the owner, generation and expiry before starting again. Never clear a lease by hand.
- For a lease fault, `freshness_expired` means the local confirmation deadline passed. `lease_lost` means the database could no longer confirm this owner. `renewal_unconfirmed` means a transient failure or timeout ended a strict check with pause tolerance off. `writer_defect` means a permanent writer failure, such as an invalid runtime configuration or a non-retryable database error. Check ownership and the database before replacement. A temporary suspension that recovers leaves no fault.

`freshnessDeadlineAt` is the writer watchdog’s last accepted deadline in Unix milliseconds, projected at lease confirmation. A missing or malformed declaration reads as null. The writer withdraws the declaration when the wall clock is off by more than a second against the monotonic clock, and declares again at the next confirmation. After the last write, a clock jump or a newer deadline can go unobserved. A declaration alone cannot prove why or when the process exited.

`taskStopRequested` reports the socket wrapper’s stop marker separately. The wrapper writes `stop.json` beside `operator.json` before forwarding TERM or INT. A marker for this run applies across its launch attempts. Ignore only a verified earlier run. A malformed or unreadable marker raises an alarm. A missing marker cannot rule out a stop if publication failed. Check [the host exit table](supervisor.md#read-the-private-host-history) for exit 84. Never remove a marker to permit another attempt.

`stopRequested` records the writer’s own receipt of TERM or INT independently of a fault. A forced exit or failed publication can lose either observation. `first_fault_unknown` cannot rule out a fault. A watchdog exit alone cannot identify the phase. A startup refusal can precede publication. Never use this file to authorize a restart or clear a lease.

### When the host’s clock is set

- **Set back:** the writer publishes no snapshot until the clock has passed the last time it told. Then it goes on by itself. A step of a few seconds costs at most one or two of the five-second reports. A step of ten minutes silences it for ten minutes. After several steps the highest time told counts. Until then the checker says `future_snapshot`, and it can name no renewals, accounts or team availability. The outside reader sends no message about this silence.
- **Times after a step back of more than one second:** the rows, `since` in `secretStore` and `at` in `missedInventory` move back with the clock, so their ages stay right. `since` in `outside` does not move. The same event can therefore carry an earlier time than in the report before. Do not take it for a new one. None moves before `startedAt`: what is older is dated there and looks younger than it is. Only an inventory from before is left out until the next one, and its `count` starts again. `startedAt` and `firstFault` never move.
- **Set forwards,** which is also what a host looks like that was suspended: the snapshot goes on at once. Its rows look as old as the new clock makes them, until the next reading. If the clock is then set back again, what was recorded before both steps looks too old or is left out: rows until the next reading, `since` and `at` until they next change.
- **Automatic replacement** reliably survives only a step back of a few milliseconds. After a larger step, in either direction, the supervisor may refuse it until the next restart, although the report is back.

Once the clock has caught up, the last file from before the step looks recent until the next report replaces it, which usually takes up to five seconds. If the writer hangs, that lasts up to 30 seconds. The `sequence` does not rise in that time.

## Select the profile

[Prepare the database](database.md) before starting the managed workers. With a prepared base and local images, [run the managed supervisor](supervisor.md) to start and stop one generation. The manual checks below describe the socket layout it uses. Only direct commands print the socket publisher and verification messages shown below. The packaged supervisor runs these checks itself and reports the failed stage on the host. It disables Docker service logging and discards the output of Pools and the proxy.

Personal installations omit this file entirely. Keep the existing Gateway image, command, port mappings and engine. The managed profile requires a base Docker Compose file with separate `engine`, `proxy` and `gateway` services. Gateway already shares the engine's network namespace. Set `cap_drop: [ALL]` and `security_opt: ["no-new-privileges:true"]` on Gateway and Proxy in the base file. The overlay inherits both lists because some Compose versions append duplicate entries and reject the result. The engine listens on loopback port 39869 for Gateway and the other workers, and 39874 for Pools. Configure [both listeners](#release-a-frozen-workers-name) before starting the overlay. Any existing port publication belongs on the engine service. Use a fresh project and volume per task, including after a crash.

Pin all three application images by digest. The Pools image must start the worker independently of iii Compose. The proxy image must keep the Unix-only network restriction. Keep the Gateway image identical in both modes and bundle [unix-peer](../../../packages/unix-peer) inside each artifact. Both images need an immutable `/usr/bin/python3` with the standard library, a trusted Node runtime and root-controlled parent directories. Neither process may modify them. Use separate PID namespaces and the same UID mapping across containers.

Review the merged declarations before launch. Set `POOLS_IMAGE` to the worker image reference and `POOLS_DSN_FILE` to an absolute host file path. The file holds the managed writer’s PostgreSQL connection string. Make it readable only by the mapped worker UID, outside every shared tree. From this directory run

```sh
set -o pipefail
docker compose -p "$PROJECT" -f "$BASE" -f compose.yaml config --format json |
  python3 -IBS check_layout.py
```

The check rejects conflicting declarations such as additional groups. It checks a narrow base contract. It cannot attest images, host paths, volume freshness, actual process identities, database policy or the live engine. Check the deployment independently. Never supply a control socket, host filesystem, credentials or unrelated files through a code mount. Reserve the three service UIDs and their groups exclusively for these roles. No unrelated processes under those UIDs, privileged workers, shared PID namespace or capability grants.

| Process                  | UID:GID     | /run/managed |
| ------------------------ | ----------- | ------------ |
| Managed worker           | 10002:10004 | Read/write   |
| Gateway                  | 10003:10004 | Read-only    |
| Proxy                    | 10008:10008 | Absent       |
| Engine and other workers | 10001:10001 | Absent       |

The Docker local volume driver mounts a fresh tmpfs at `/run/managed` owned by 10002:10004 with mode 0710. Gateway can traverse the directory and connect to a known socket. It cannot list, write, rename or unlink entries. Neither proxy volume carries the socket. No worker receives supplementary groups. A stale socket must stop startup. Retire the whole project and its task-local volume after all clients and workers have stopped.

Only `pools` receives the writer file, mounted read-only at `/private/pools.dsn` and selected by `POOL_DATABASE_URL_FILE`. Gateway must have no database settings. Workers with separate database roles may use that setting for their own files. The team-only assembler and task in the parent directory expose a private configuration directory to the engine and its Gateway child. Do not use them to launch a managed Gateway. Keep lease ownership, database grants, private inputs and state mounts out of Gateway, including through iii settings and process environment. A shared network namespace still permits loopback traffic. The database must require authentication even on loopback, with no usable credential or trusted local rule for Gateway. The declaration check covers both the Gateway socket and the two sidecar volumes. It does not establish trust in another worker, a service on a TCP port or a database generation.

## Share the proxy listeners on Linux

The old proxy UID 10001 cannot reach the mode 0600 vault or SOCKS sockets owned by Pools (10002). Pools cannot reach a mode 0600 proxy socket under a different UID either. Ordinary shared mounts leave those connections closed. Use two additional task-local tmpfs volumes with Linux POSIX ACL support. Keep Gateway off both. Give each runtime only the numeric identity in the table, with no supplementary groups. Supply Python 3 with the standard library in both containers.

| Directory | Writable by | Read-only client | Listeners |
| --- | --- | --- | --- |
| `/run/pool/in` | Proxy | Pools | `proxy.sock` |
| `/run/pool/out` | Pools | Proxy | `vault.sock`, `socks.sock` |

Use [socket_access.py](socket_access.py) in each container under its service UID, from an immutable directory. Reserve these mounts for sockets alone. The helper checks numeric credentials. No account names or root helpers are required. The overlay sets the socket paths and mount directions. It needs the base services and their other inputs. It does not start the programs for you.

Before starting either service, stage the same fresh per-task proxy key in two separate owner-only files, one per service UID. Mount each read-only outside the socket directories and set `POOL_PROXY_KEY_FILE` in each service to its own copy. Give both services their private `POOL_ACCOUNTS_FILE` and give only Proxy the separate `POOL_VAULT_KEY_FILE`. See [the proxy inputs](../../cliproxy/README.md). Do not put keys in `/run/pool/out` as in the parent example.

1. Before binding, run `python3 -IBS socket_access.py publish proxy` in the proxy container. Wait for `proxy waiting for listeners` on stdout. Each publisher requires its own server directory to be empty, owned by the service and mode 0700. It checks that the client mount is read-only. Keep the publisher running.
2. Start `/bin/restrict /bin/pool-proxy` in that container. It binds with umask 0177. Wait for `proxy listeners shared` and exit zero from the publisher. Run `/bin/restrict /bin/pool-proxy check` in the same container and require exit zero before starting Pools.
3. Run `python3 -IBS socket_access.py publish pools` in the Pools container. Wait for `pools waiting for listeners`, then start the managed worker with **umask 0077**. Its vault and SOCKS sockets must start at 0700 so the publisher can wait for both listen callbacks to set 0600. Pools sets its own mask for the Gateway socket. Expect `pools listeners shared` and exit zero. Each publisher waits up to 180 seconds. Stop the task on a publisher failure, a failed check or the exit of a long-running service.
4. After all listeners bind, run `python3 -IBS socket_access.py check proxy` and `python3 -IBS socket_access.py check pools` in their respective containers. For a compatible Gateway, also run `python3 -IBS socket_access.py check gateway` in its container. Expect each role to report `socket layout verified`. Check service readiness separately. A stale inode can retain correct metadata.
5. On refusal or replacement, stop the whole task and discard its socket volumes. Never reuse, unlink or repair a listener while serving.

The publisher requires private mode 0600 listeners. It grants only the named client UID read/write access to each socket and then search permission on the directory. Modes become 0660 and 0710. The group bits show the ACL mask. The owning group and everyone else have zero access. A second user in the Gateway group therefore cannot use these listeners. The operating system must preserve numeric IDs and ACLs across mounts. The Linux check uses synthetic listeners. Actual service images, a host's users and mounts and any cloud environment need separate verification.

## Release a frozen worker's name

Start the base engine service with `iii --config /path/to/managed-engine.yaml` using [this iii 0.28.0 example](managed-engine.yaml) and a private, writable `./config` directory. The Docker overlay changes the Pools connection address. It leaves the base engine command alone. If you have an existing configuration, add the second listener to the same engine and restart it. Keep both listeners on loopback and unpublished. Leave ports 39871 and 39872 free for the [Access API and SCIM defaults](../../../workers/access/README.md). Apply the same access controls to both. The example assumes trusted local workers and gives anyone who can reach either port access to the engine.

If **iii Compose** starts the engine, merge this block into its existing engine settings. An explicit manager replaces the listener inferred from `engine.url`. The main port and URL must match.

```yaml
engine:
  url: ws://127.0.0.1:39869
  workers:
    iii-worker-manager:
      host: 127.0.0.1
      port: 39869
    "iii-worker-manager#pools":
      host: 127.0.0.1
      port: 39874
      idle_timeout_ms: 6000
```

This block configures the engine only. iii Compose 0.28.0 reserves `III_URL` and sets it to the daemon's engine URL for all its children. Launch Pools separately with `III_URL=ws://127.0.0.1:39874` in the same network namespace and iii namespace. The Docker overlay does this. Adding Pools as a child of the main iii Compose project, as in the scratch install, leaves it on the main listener.

The [worker manager](https://github.com/iii-hq/iii/blob/iii/v0.28.0/engine/src/workers/worker/README.md#configuration) sets a timeout **per listener**. The standalone test example gives every session on port 39874 six seconds (6000 ms). The packaged release generates a 30000 ms timeout for that listener. Neither timer changes the database lease. Point only Pools there. Keep Gateway, Access, Ledger, Watch, Events, the vault backend, stock workers and other clients on 39869 with the 60-second default. A long synchronous job such as a forecast can delay a worker's ping replies. The two listeners share the same worker registry and namespace. Keep the name `pools` and the default conflict policy (`reject`).

Any bytes the engine reads from a worker reset the timer, including a WebSocket pong. Outgoing pings do not. The engine checks whether to ping quiet connections every third of the timeout, every two seconds here. A quiet worker that answers stays connected. A worker still answering pings can retain its name even if its application stalls.

Size the timeout for the longest healthy gap between incoming bytes, including worker stalls, engine scheduling and transport delays. Allow headroom for a ping and reply. If the last read was four seconds ago, a six-second timeout leaves only two seconds. A local worker stayed registered through 125 seconds without model requests and a 32-second stream with a three-second event loop stall. This does not guarantee three seconds of slack. Test peak load before rollout.

For freeze recovery near one lease, start with a timeout equal to the lease and increase it if healthy gaps require more. The example uses the six-second test lease. For the default 30-second lease, use 30000 ms as a starting point. A shorter timeout cannot shorten the lease. To restore the engine default, remove `idle_timeout_ms` and restart. Zero disables eviction.

Only the database lease authorizes a new generation. See [Pools recovery](../../../workers/pools/README.md#recovery-time) for the measured times and replacement requirements.

## Use the connected socket

The two services validate their own environment at startup. Both use the same path under separate names. Gateway uses `GATEWAY_MANAGED_SOCKET`, `GATEWAY_MANAGED_LOCAL_UID`, `GATEWAY_MANAGED_PEER_UID` and `GATEWAY_MANAGED_PEER_GID`. The worker uses `POOLS_SOCKET`, its process UID, `POOLS_PEER_UID` and `POOLS_PEER_GID`. These supply `path`, `localUid`, `expectUid` and `expectGid` respectively. Use the exact values in [compose.yaml](compose.yaml).

- Call `requirePeerSupport()` before either managed endpoint binds or registers. A failed probe stops startup. Personal mode never runs the probe.
- The managed worker must require `POOLS_SOCKET=/run/managed/worker.sock`, refuse an existing entry without removing it, and bind with umask 0117 for socket mode 0660. Accept paused connections. Before reading anything or attaching a parser, await `verifyPeer(socket, options)`. Reject on false or error.
- A compatible Gateway must await `connectManaged(options)`. Only then give the returned paused socket to the HTTP client. Use that exact connection once. Do not reconnect by pathname, pool it across replacements or retry after sending. Fail closed when the peer is unavailable. Never fall back to personal processing.
- Node's public `net.Socket` API does not expose Linux peer credentials. The check passes the same open socket to a short-lived Python process as descriptor 3 via Node's supported child process stdio. The interpreter and snippet are fixed, the environment is empty, and configuration goes to standard input. The helper reports only success on standard output. Only a successful check within the two-second child timeout permits use. Budget a process per side per connection and bound concurrent accepts and requests in the host applications.
- [SO_PEERCRED](https://man7.org/linux/man-pages/man7/unix.7.html) reports credentials captured at connection or listen time. Each side verifies the other UID and primary GID in addition to the path, mount and file metadata. PID is not an identity across container namespaces. A different listener UID is rejected even with matching filesystem metadata. This binds the connection to the dedicated identity. It cannot authenticate code running as that identity, detect a compromised host, distinguish two generations sharing a UID or prevent a trusted peer from handing off a descriptor. Keep readiness, fencing, user authentication and authorization independent.

## Exercise the layout

Use a disposable Linux x64 or ARM64 Docker host with Docker Compose, a local copy of the Python image pinned in [tests/check.py](tests/check.py), and the repository's frozen dependencies. Set `LINUX_NODE` and `LINUX_III` to verified Linux executables for the host architecture from Node 26.15.0 and iii 0.28.0. The check verifies their bytes, builds one fixture bundle with the installed SDK, and runs

```sh
python3 -IBS tests/check.py
```

The managed fixture also runs both publishers, exchanges synthetic bytes over all three sidecar sockets and checks the read-only mounts, denial for the Gateway identity, stale directory refusal and detection of changed socket permissions. The fixture uses a real isolated iii engine, synthetic workers and one loopback HTTP endpoint. It publishes no ports and pulls no images. It checks both profiles with the same bundle, owner-file absence, a synthetic writer file readable only in the managed worker container, refusal of unrelated identities, a stale socket and a replacement that receives no application bytes. Only the isolated replacement fixture gets SETUID to bind and listen under different UIDs. The test never starts the actual application workers or a database. The timing samples are local observations, not a throughput guarantee.

The test kills the managed stub after binding but before worker registration. It verifies that teardown removes the project and its socket volume, then restarts under the same project name and requires an empty socket directory before binding. It also interrupts the replacement fixture immediately after container creation and checks cleanup before reusing the name.

The Ubuntu test shard for `unix-peer` invokes the same check with `--pull`. This mode needs Python with `venv` and pip. It installs PyYAML 6.0.3 in a temporary virtual environment for the assembly, offline stock, runtime and managed layout tests. It removes that environment before pulling the pinned image and starting the isolated projects. Both modes run the supervisor shutdown tests without site packages. Disposable containers mask the interpreter directory to exercise missing and misplaced helpers, nonzero exits, malformed replies and timeouts. A positive control uses the image's real Python interpreter and Linux socket credentials.
