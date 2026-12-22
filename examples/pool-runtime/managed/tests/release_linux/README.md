# Rehearse the managed release on Linux ARM64

Use a fresh GitHub-hosted Ubuntu 24.04 ARM64 VM with the repository's pinned Node and pnpm versions, locked dependencies, Go from the proxy module, PostgreSQL 18 with `pg_stat_statements`, OpenSSL, GCC, Docker, Buildx and Docker Compose. The exercise needs passwordless sudo, a local empty Docker daemon, tmpfs with POSIX ACLs and anonymous access to the build inputs. Use a read-only checkout without persisted credentials. Fetch enough history to include two compatible release commits. Set `EARLIER_SHA` and `LATER_SHA` to their full commit IDs. The earlier commit must be an ancestor of the later one and both must be in the checkout’s history. Both need the generation-scoped sampling mode, writer signals, the packaged host checker, packaged sampling commands, the same Watch storage format, Node version and locked stock inputs. From the repository root run

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build "$EARLIER_SHA" "$LATER_SHA"
```

Allow 20 minutes for the default install, upgrade and rollback. It deliberately stops the four normal tasks, injects the journal hold after the healthy rollback checks and exercises a blocked cleanup. To test automatic replacement as well, allow 45 minutes and use `--build-with-restarts` instead. Each command prints its elapsed seconds after cleanup.

The builder exports each commit into a separate directory, installs its locked dependencies, builds the proxy and workers, and runs its own [release commands](../../release.md). The builds use different runtime revisions and the same synthetic services. The registry listens only on runner loopback. The administrator installs from each verified archive and compares running container IDs and mounts to the pinned images and generated task files. The four normal starts, refusal exercises and any automated replacements share one database and engine store. Each start uses a new task directory. The fourth start unpacks the original archive again. A failure stops the exercise. Discard the entire VM afterward.

PostgreSQL, the engine, stock workers, proxy, Pools, Access, Ledger and Watch are real. The vault backend, route worker, usage endpoint, issuer, accounts and keys are disposable fixtures. The route worker terminates the proxy’s usage requests on loopback. It never resolves a name or forwards a connection. The runtime trusts a disposable CA. A direct host command accepts the disposable database CA from the shell. The installed preflight must refuse that setup with plain Node and pass with the trusted PATH launcher for the same binary. The proxy notice file is a test marker. Do not distribute these images.

In the default, grace and restart exercises the Gateway service stays stopped. A client in its image uses its numeric identity and the read-only managed socket. No model traffic, real provider or external alarm destination is involved. The readers verify fresh audit, usage retention and Watch files. Missing, stale and delivery-failure conditions are tested against copies of the audit and Watch readings. Watch must report a healthy monitor with `sampling: not_configured` and `mode: snapshot_only` during setup. Each later explicit start needs healthy capacity after two advancing regular captures. This checks rollback across runtime builds with the same schema, not upgrades from older schemas.

The first generation follows [Turn on minute sampling](../../release.md#turn-on-minute-sampling) with `--snapshot-only`. The synthetic usage endpoint initially omits one subscription window. The running Pools container must see one connected slot with both windows and one reporting unknown quota. Both the packaged `--check` and draft commands must report exactly one subscription missing windows without creating a file. After the endpoint returns both windows, the same check must pass without writing a file. The packaged reader must draft the two authorized plans from the passive snapshot. The harness checks the draft against the fixture plan before installing it. The second generation enables `--sampling-inputs` in the same unpacked release with the restricted sampler login. The upgrade and rollback keep sampling on. All three explicit sampling starts require the packaged status command to show two new readings in consecutive minutes since readiness. The test uses the restricted Watch login and Watch’s own reader to confirm fresh windows for both accounts before the hold and for the unblocked account after it. It never writes a Watch reading itself.

On each normal start the host runs the installed writer checker twice and requires both the heartbeat timestamp and sequence to advance. The independent Pools reader also verifies the writer’s generation in the read-only mount. The exercise keeps the private snapshot out of the logs.

After the first enabled pair, the fixture revokes only the sampler’s INSERT on `watch_readings`. The last regular timestamp must stay fixed. The same live writer must still expect captures. After 120 seconds a fresh Watch heartbeat must report unhealthy and the private writer snapshot must show `capture_unconfirmed` with the policy lock still authorized. The fixture restores INSERT even if a check fails. A new regular capture must restore health and replace the warning with `recorded` before the next installation.

The disposable cluster counts the sampler’s database challenge, the writer’s confirmation and the writer’s renewal queries using `pg_stat_statements` in the maintenance database. Each explicit sampling start must show one challenge and confirmation and two renewal queries for two consecutive minutes measured after readiness. A sampler can start while the supervisor is still preparing the other services. The database proof covers startup and the query count starts at seconds 40–54 of a UTC minute after readiness, once any earlier tick has passed its deadline. An unavailable minute before that interval is reported separately. Only counts leave the database. Service logs stay off.

The fixture inserts one synthetic uncertain refresh in the disposable account journal. The fixture waits for both observations from the scheduled probe at second 35 before inserting the hold. The private operator query must find the hold while the draft check still passes. The passive snapshot must retain both healthy observations from before the hold through the next capture. The next regular reading must carry `needs_reconciliation` with no windows for that account. Its peer keeps both windows. Watch’s page projection must show one healthy account out of two and omit the private occurrence identifier. The exercise leaves the hold in place until the disposable cluster is destroyed. It never performs a provider refresh.

The administrator also runs the packaged host checker on every normal start. Require a matching ready generation, an advancing heartbeat, private host-only storage and a verified clean writer exit retained after shutdown. After rollback, a separate start uses a malformed synthetic routing key. Expect a blocked run with writer exit 72 and no surviving task containers. After verifying the refusal and cleanup, the fixture acknowledges that synthetic block. It starts the candidate again with a fresh task and an independent read-only socket holder. It waits for the supervisor warning, suppresses the next renewal and verifies exit 81. The holder must still be running after cleanup fails. Both installed checkers must read the blocked history with zero launches. The candidate must explain the attachment without printing the holder ID. The fixture retires its own holder and volumes and leaves the final host block in place.

## Check automatic replacement and rollback

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-with-restarts "$EARLIER_SHA" "$LATER_SHA"
```

Both modes require the later build to declare `automaticWriterRestart: true` in its verified `release.json` and `III_EFFECT_FAILURE_WIRE_MODE: redacted` in the generated environments for Pools, Access, Ledger and Watch. Only the earlier build may omit a declaration. The harness prints each skipped check and rejects incorrect values on either build. The later build must also supply `POOL_EVENTS_FAILURE_MODE: redacted` to the engine. Neither build may set an engine-wide mode or enable OnePassword for the synthetic backend. For each declaration the harness checks the running environment and the worker’s own status and failure-detail registrations after each start, including automatic replacements. For the Events recorder the first registration is `events::on-log`.

Restart mode also boots a separate frozen engine image from each revision with the packed OnePassword worker and its verified WebAssembly module. Each runs without an external network, bootstrap file or token. Egress is inert. The harness lists the registrations owned by OnePassword, Events and its recorder and checks the declared formats. It never invokes the status or failure-detail functions in this image. This proves startup and format only. It exercises no vault operation or live account.

The later build must also declare `managedSocketStatusProducer` as the integer `1`. The harness checks this declaration separately for each verified release and prints `not asserted` if the earlier build omits it. This checks the writer declaration alone. The Gateway stays stopped during this exercise.

Compare the time from starting the installed supervisor to creation of its readiness file for the earlier sampling start, upgrade and rollback. The initial snapshot-only start has a different workload. Replacement times run from the old writer’s exit to the new readiness file, including the lease wait.

An earlier build without restart support still runs setup, sampling and rollback. The harness prints `restart not asserted for <build>: not supported` for that build. In restart mode, the harness checks each build that declares restart support to verify that TERM leaves the correct stop marker and no extra launch.

This mode inserts the journal hold on the upgrade so the same row survives both replacements and rollback. It includes the serving grace exercise on a second host. Across each replacement, poll the installed host checker every five seconds. Report the maximum age and the largest gap between observed heartbeat timestamps. A failed read, a different run or a gap above 30 seconds fails the exercise.

The original Watch reader must see the new file within 75 seconds of readiness. Watch publishes at second 15 of each minute and the previous generation’s file is cleared before launch. Still require a healthy Watch reading at or after the new regular capture.

With the hold still in place, the upgraded build skips the writer's next renewal using a disposable PostgreSQL trigger. The trigger leaves the original lease untouched. The installed supervisor must see exit 81, verify the same expired predecessor and start a new generation. The rehearsal then pauses only the disposable PostgreSQL cluster for 28 seconds. It compares the original container's exit 82 timestamp with the declared freshness deadline and reports the absolute difference in milliseconds. The limit is 1,000 ms.

Both failures must leave the host lock held against a second launcher. No new container may exist until at least 30 seconds after writer exit. The exercise checks retirement of the old task, the generation increase, the operator history, a competing lease acquisition, both original external readers and a later regular capture. The account on hold must still need reconciliation. The final TERM must stop the supervisor without another replacement.

Rollback starts the original archive with a new task while the upgraded build’s stopped task, both replacement directories and final stop marker remain in place. The old launcher must advance the run sequence and generation, keep the two completed recoveries, make no replacement of its own and drain cleanly. Both rollback readings must show the same account on hold. Check the journal row, stop marker and task plans again before deleting the retired tasks.

## Check Watch shutdown during automatic replacement

Use one fresh hosted VM per mode, with the same two pins as above. The earlier revision must predate the Watch transport cutoff and the later one must include it. Pass one of these modes in place of `--build`.

| Writer exit | Earlier revision | Later revision |
| --- | --- | --- |
| 81 | `--build-watch-before-81` | `--build-watch-after-81` |
| 82 | `--build-watch-before-82` | `--build-watch-after-82` |

Both modes start sampling and poll the notice queue. No receiver is installed. For exit 81 a disposable database policy makes the renewal see no lease while a claim is in COMMIT. Only that Watch backend pauses. The lease must remain locked after the client exits. For exit 82 the fixture delays renewal before it takes the lease lock, then freezes PostgreSQL for 60 seconds while the sender is polling. The writer must exit at its declared watchdog deadline.

The earlier revision must block with `shutdown_unverified` and zero launches. The later one must retire Watch with exit 0 in under nine seconds and replace all six original containers at the next generation. The exercise prints per-service Docker timings and the corresponding host decisions. The supervisor applies its ordinary checks throughout.

## Check the ordinary Gateway in managed mode

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-with-gateway "$EARLIER_SHA" "$LATER_SHA"
```

Allow 45 minutes. The later archive must declare `"managedGateway": true` beside `automaticWriterRestart` in its verified release manifest. An earlier release without the key prints “managed Gateway not asserted” and still runs as the original pool and rollback. The declaration means the packaged Gateway accepts `GATEWAY_MODE=managed` and implements handover. It makes no claim about starting it from the archive or following a replacement.

This is a harness arrangement, not an operator instruction. The supervisor refuses a Gateway registered on the pool engine. A second loopback manager runs on the same disposable VM. With the real socket mounted and the second manager missing `pools::status`, check the live and ready probes and a device start. Then a test worker relays only status reads to the pool engine. The same Gateway must become ready. Treat the VM and those reads as trusted. Verify the eight app-only panel registrations separately. Reading the panels requires the console and its own trusted connection. Only a current successful status read and a verified socket let traffic through. The ordinary Gateway image runs its own entry point as 10003:10004 with the task socket volume read-only at `/run/managed`. Pools runs as 10002:10004. Both check the peer on the connected socket. The listener speaks HTTP. A loopback TLS fixture serves the CLI command dispatcher with a test browser and memory keychain.

For byte comparisons and interrupted exchanges only, the Gateway expects a separate test listener as 10010:10004. Its client runs as 10003:10004 on the real writer mount. It compares each complete control reply with the same public response, including successful and refused operations. The lost-reply case consumes the writer reply before closing the test socket without sending headers. Pause the disposable Access process during one verification to observe the complete writer refusal. Check the local retry indication before and after writing a model request, discovery request and WebSocket handshake. Only the synthetic provider handles model requests. Its turn count, recorded attempts and routing adjustments distinguish a retry from a single dispatch. No external quota or invoice is measured.

The exercise checks sampling after a disconnect, stops the Gateway and confirms the same writer still serves direct peers. It then reinstalls the earlier archive, verifies a fresh generation and checks another regular sample.

## Check the serving grace on a second host

To add only the serving grace exercise to the default run, use the following command. The later release must support serving grace and the task stop marker. The runner also needs util-linux, a private mount namespace and Linux process descriptors.

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-with-grace "$EARLIER_SHA" "$LATER_SHA"
```

The default exercise ends with the refused start and a blocked host. The combined exercise then installs the later release with a fresh engine, inputs, control root, task and PostgreSQL cluster in a separate mount namespace on the same disposable runner. The first host stays blocked. Neither block is acknowledged.

The second host freezes its own PostgreSQL processes after a fresh lease grant. A 10-second freeze must withdraw readiness, recover the original writer and generation within the 20-second serving check and pass the socket and competing-writer checks again. The second freeze lasts until the launcher reports grace expiry. The harness times the real serving check from entry through return. It holds a Linux process descriptor for the Pools worker across both freezes. The same process must be alive when the launcher reports its decision and gone after shutdown. A final confirmed connection failure permits `database_grace_expired`. An inconclusive timeout permits only `readiness grace expired`. An earlier writer exit fails the proof. At grace expiry the harness sends TERM to the task wrapper, checks for its stop marker and resumes the cluster. The host must retain the serving failure and a blocked restart decision with no launch. The cluster resumes even on failure. Verify cleanup and the second blocked host, then confirm the first control record is unchanged.
