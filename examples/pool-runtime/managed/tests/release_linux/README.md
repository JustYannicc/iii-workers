# Rehearse the managed release on Linux ARM64

Use a fresh GitHub-hosted Ubuntu 24.04 ARM64 VM with the repository's pinned Node and pnpm versions, locked dependencies, Go from the proxy module, PostgreSQL 18 with `pg_stat_statements`, OpenSSL, GCC, Docker, Buildx and Docker Compose. The exercise needs passwordless sudo, a local empty Docker daemon, tmpfs with POSIX ACLs and anonymous access to the build inputs. Use a read-only checkout without persisted credentials. Fetch enough history to include two compatible release commits. Set `EARLIER_SHA` and `LATER_SHA` to their full commit IDs. The earlier commit must be an ancestor of the later one and both must be in the checkout’s history. Both need the generation-scoped sampling mode, writer signals, the packaged host checker, packaged sampling commands, the same Watch storage format, Node version and locked stock inputs. From the repository root run

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build "$EARLIER_SHA" "$LATER_SHA"
```

Allow 20 minutes for the default install, upgrade and rollback. It deliberately stops the four normal tasks, injects the journal hold after the healthy rollback checks and exercises a blocked cleanup. To test automatic replacement as well, allow 45 minutes and use `--build-with-restarts` instead. Each command prints its elapsed seconds after cleanup.

The builder exports each commit into a separate directory, installs its locked dependencies, builds the proxy and workers, and runs its own [release commands](../../release.md). The builds use different runtime revisions and the same synthetic services. The registry listens only on runner loopback. The administrator installs from each verified archive and compares running container IDs and mounts to the pinned images and generated task files. The four normal starts, refusal exercises and any automated replacements share one database and engine store. Each start uses a new task directory. The fourth start unpacks the original archive again. A failure stops the exercise. Discard the entire VM afterward.

The log is public. When one of the release's own commands fails, it names the command, its exit code and the command's sentence, if that is one of the fixed ones in `packaged.py`. Of any other line it gives only the length.

PostgreSQL, the engine, stock workers, proxy, Pools, Access, Ledger and Watch are real. The vault backend, route worker, usage endpoint, issuer, accounts and keys are disposable fixtures. The route worker terminates the proxy’s usage requests on loopback. It never resolves a name or forwards a connection. The runtime trusts a disposable CA. A direct host command accepts the disposable database CA from the shell. The installed preflight must refuse that setup with plain Node and pass with the trusted PATH launcher for the same binary. The proxy notice file is a test marker. Do not distribute these images.

While the host is stopped before the upgrade, the rehearsal builds on a separate settings image pinned to the later runtime and iii binary. Neither archive includes it. Its only network is loopback inside the container. It has a private temporary home and one configuration directory. The rehearsal checks the complete synthetic values against the Gateway schema, provisions the entry with the host lock held, then compares a cold read from the read-only mount with the original value. It checks that a durable write fails and a memory-only change invalidates approval. An explicit update backs up the prior entry and receipt before replacing them. A reset, a replacement directory with identical bytes and another container holding the parent directory must all fail verification.

The isolated check refuses other running containers with bind mounts because a live mount can outlast a rename of its source. Before each settings container is created, maintenance reserves the host with a blocked control record. The operator checker can report unavailable during this window. Only confirmed removal and an empty managed project inventory restore the stopped record. On interruption, reconcile outstanding Docker operations and the private store before acknowledging shutdown. The writable engine can create its own observability defaults. After removal the rehearsal discards only that generated entry, leaving just `gateway.yaml` for the cold read.

In the default, grace and restart exercises the Gateway service stays stopped. A client in its image uses its numeric identity and the read-only managed socket. No model traffic, real provider or external alarm destination is involved. The readers verify fresh audit, usage retention and Watch files. Missing, stale and delivery-failure conditions are tested against copies of the audit and Watch readings. Watch must report a healthy monitor with `sampling: not_configured` and `mode: snapshot_only` during setup. Each later explicit start needs healthy capacity after two advancing regular captures. This checks rollback across runtime builds with the same schema, not upgrades from older schemas.

The first generation follows [Turn on minute sampling](../../release.md#turn-on-minute-sampling) with `--snapshot-only`. The synthetic usage endpoint initially omits one subscription window. The running Pools container must see one connected slot with both windows and one reporting unknown quota. Both the packaged `--check` and draft commands must report exactly one subscription missing windows without creating a file. After the endpoint returns both windows, the check waits up to 150 seconds for the complete reading: the proxy's own reader pauses for two minutes after an incomplete one, and normally the writer's scheduled inventory at second 35 comes sooner. Then the same check must pass without writing a file. The packaged reader must draft the two authorized plans from the passive snapshot. The harness checks the draft against the fixture plan before installing it. The second generation enables `--sampling-inputs` in the same unpacked release with the restricted sampler login. The upgrade and rollback keep sampling on. All three explicit sampling starts require the packaged status command to show two new readings in consecutive minutes since readiness. The test uses the restricted Watch login and Watch’s own reader to confirm fresh windows for both accounts before the hold and for the unblocked account after it. It never writes a Watch reading itself.

On each normal start the host runs the installed writer checker twice and requires both the heartbeat timestamp and sequence to advance. The independent Pools reader also verifies the writer’s generation in the read-only mount. The exercise keeps the private snapshot out of the logs.

After the first enabled pair, the fixture revokes only the sampler’s INSERT on `watch_readings`. The last regular timestamp must stay fixed. The same live writer must still expect captures. After 120 seconds a fresh Watch heartbeat must report unhealthy and the private writer snapshot must show `capture_unconfirmed` with the policy lock still authorized. The fixture restores INSERT even if a check fails. A new regular capture must restore health and replace the warning with `recorded` before the next installation.

The disposable cluster counts the sampler’s database challenge, the writer’s confirmation and the writer’s renewal queries using `pg_stat_statements` in the maintenance database. Each explicit sampling start must show one challenge and confirmation and two renewal queries for two consecutive minutes measured after readiness. The writer asks the journal once more for its own report at the end of each scheduled inventory, at second 35. That query is counted apart and must match the number of inventories the writer finished in the same time. An earlier build whose writer doesn't make it must show none. A scheduled inventory rarely gives nothing. The proxy's own reader then reads the accounts once their last reading is 75 seconds old. Of all counted minutes in a rehearsal, one such minute passes if a new reading, normally that one, came before the last one was 80 seconds old, and shows as the warning “Scheduled inventory missed” on the run's page. The count begins with a minute whose inventory was good. A second missed one fails, and so does one without a new reading in that time or a writer that makes no inventory at all. A missed one right before a count is held to the same rule. One missed during the first generation's wait for the complete reading shows as the same warning and counts too, but there the reading may take the whole 150 seconds. Other minutes aren't looked at. A sampler can start while the supervisor is still preparing the other services. The database proof covers startup and the query count starts at seconds 40–54 of a UTC minute after readiness, once the writer has finished an inventory and any earlier tick has passed its deadline. An unavailable minute before that interval is reported separately. Only counts leave the database. Service logs stay off.

The fixture inserts one synthetic uncertain refresh in the disposable account journal. The fixture waits for both observations from the scheduled probe at second 35 before inserting the hold. The private operator query must find the hold while the draft check still passes. The passive snapshot must retain both healthy observations from before the hold through the next capture. The next regular reading must carry `needs_reconciliation` with no windows for that account. Its peer keeps both windows. Watch’s page projection must show one healthy account out of two and omit the private occurrence identifier. The exercise leaves the hold in place until the disposable cluster is destroyed. It never performs a provider refresh.

The administrator also runs the packaged host checker on every normal start. Require a matching ready generation, an advancing heartbeat, private host-only storage and a verified clean writer exit retained after shutdown. After rollback, a separate start uses a malformed synthetic routing key. Expect a blocked run with writer exit 72 and no surviving task containers. After verifying the refusal and cleanup, the fixture acknowledges that synthetic block. It starts the candidate again with a fresh task and an independent read-only socket holder. It waits for the supervisor warning, suppresses the next renewal and verifies exit 81. The holder must still be running after cleanup fails. Both installed checkers must read the blocked history with zero launches. The candidate must explain the attachment without printing the holder ID. The fixture retires its own holder and volumes and leaves the final host block in place.

### Check engine trace storage

The later archive must declare `engineTracePolicy: "off-v1"`. Only the earlier build can omit it. In that case both original starts are positive controls. They must return fresh successful Pools status spans and trace summaries including internal activity from both managers. The stopped-host upgrade verifies the earlier archive digest, converts the legacy policy and reports both the migration and retained archive. If both builds declare the policy, require empty reads from the outset.

On every off launch, including rollback to an older reader, check the registered configuration, live trace and log sampling rates, store health and disabled archive. Twice issue a successful status call, observe the wide event, wait for the writer to retire a signed synthetic outbox delivery and match it in Events. Then require successful detailed and summary reads with zero totals on both managers. These checks also run after each automatic replacement. The retained SQLite file, row count and newest span timestamp must remain unchanged. The independent fresh host in the grace exercise must have no trace database or WAL. This checks the startup policy and live audit delivery. It does not simulate a disconnected recorder.

## Check that a failed first start can be repeated

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-first-start "$EARLIER_SHA" "$LATER_SHA"
```

Only the later release is installed, on an empty host. Its first start fails with a wrong database password, an unreachable database, a malformed `vault.key`, a busy published port, a missing proxy image and a killed supervisor, in that order. Each failure except the kill must name its reason. All are acknowledged as in the guide. The first three must leave no trace settings. The same engine directory, with a leftover `iii-observability.yaml.tmp` added, must then start with traces off. After that a start without the settings, one with a changed sampling rate and one with empty directories in place of the engine storage must all be refused without writing the file. The kill comes once, when the proxy container appears. Kills at the writes before that are covered by `test_managed_first_start.py`.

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

- For exit 81 use `--build-watch-before-81` and `--build-watch-after-81`.
- For exit 82 use `--build-watch-before-82` and `--build-watch-after-82`.

Both modes start sampling and poll the notice queue. No receiver is installed. For exit 81 a disposable database policy makes the renewal see no lease while a claim is in COMMIT. Only that Watch backend pauses. The lease must remain locked after the client exits. For exit 82 the fixture delays renewal before it takes the lease lock, then freezes PostgreSQL for 60 seconds while the sender is polling. The writer must exit at its declared watchdog deadline.

The earlier revision must block with `shutdown_unverified` and zero launches. The later one must retire Watch with exit 0 in under nine seconds and replace all six original containers at the next generation. The exercise prints per-service Docker timings and the corresponding host decisions. The supervisor applies its ordinary checks throughout.

## Check the outside reader and the manual restart

Use one fresh hosted ARM64 VM per crash. Allow 45 minutes each.

- `--build-outside-engine` replaces the writer once, restarts the reader during the gap, then kills the engine.
- `--build-outside-proxy` closes the receiver, kills the proxy and restarts the pool by hand before the receiver returns.
- `--build-outside-supervisor` kills the supervisor and leaves its containers running.

Each run installs the [reader](../../outside-reader.md) as the systemd service from the packaged guide, with a webhook and heartbeat receiver on loopback. A snapshot-only run and a sampled run of more than four minutes must stay silent, and so must a planned stop. The crash must give exactly one message. The harness then takes the shell blocks of [Restart by hand after a crash](../../supervisor.md#restart-by-hand-after-a-crash) from the packaged guide and runs them unchanged. The next start needs a higher generation and must give exactly one message that the problems cleared. The journal must not contain the receiver's address. No external destination is involved.

## Check Slack delivery

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-with-slack "$EARLIER_SHA" "$LATER_SHA"
```

Use a fresh hosted ARM64 VM and allow 60 minutes. The run refuses to start between Sunday 22:00 and Monday 09:00 UTC, when Watch may have no digest to send. The stock Slack worker is the packaged one. It talks to a [stand-in](slack.mjs) on loopback inside the engine container, which only the test's own [launcher](slack_loopback.py) permits. Tokens and messages are synthetic.

Without `--slack` the engine must have the processes, mounts and listeners of the earlier release, so the earlier revision needs the same listeners. With it, exactly one process and one read-only folder are added. The run starts with a token the stand-in refuses and with stored Slack settings that must have no effect. The pool must serve, Watch must show `deliveryFailed` and the installed [outside reader](../../outside-reader.md) must say so. An automatic replacement after writer exit 81 then picks up the corrected token and delivers last week's digest.

Next the stand-in stops answering and the fixture stops new readings, so Watch opens two incidents by its own rules. Both must arrive after the stand-in answers again. The fixture moves only the time of the last notice back six hours to get Watch's reminder, then lets readings resume. Each incident must arrive as opened, updated and recovered, once each, in order and in one thread. After a second replacement a new incident must arrive and no closed one may be repeated. Every message is matched whole. Neither token may appear in settings, logs, arguments, container records, task files or host records.

## Check the supervised Gateway

Use `--build-supervised-front` with a six-service predecessor and a candidate that declares `managedGateway`. Allow 45 minutes on a fresh hosted ARM64 runner. The harness boots the actual Gateway on the pool engine. It checks private readiness before provisioning, host loopback after provisioning, both private managers, administrator and member sign-in, one synthetic turn and the panel reads by an app caller.

Pause the disposable database for 11 seconds and separately interrupt the Gateway connection to the engine. Require a new worker ID on reconnect and a successful model discovery on the same Gateway and writer after each interruption. Report the time to recovery. Verify enrollment, two regular captures of both synthetic accounts and a subsequent Watch heartbeat. Run all listed reads through the dashboard caller. Expect gauges and forecast to report learning on this short history. This does not verify numerical capacity estimates. A failed read must identify the panel without printing its data or an error message.

After each of exits 81 and 82, check the old IDs and socket volumes are gone and a new Gateway serves. Record writer exit to writer readiness separately from readiness to the first successful turn. Exercise TERM at each startup phase and during service, including with a stopped Gateway process. During service the writer is frozen and cannot end, so the harness [ends the stop in a hurry](../../supervisor.md#end-a-stop-in-a-hurry). Require 502 and `x-should-retry: false` on both a silent request and an upgrade pending its 101. Repeat with a tools panel read held at its database query. Report each client outcome and the time from Gateway's own TERM until it exits. A Gateway that ends before that TERM, a reset, timeout, forced kill or exit at five seconds or later fails the rehearsal. Roll back to six services, then refuse removal of the exact Gateway ID during a writer failure. The host must block with its original project and no new launch. Discard the runner.

### Check the console port

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-supervised-front-console "$EARLIER_SHA" "$LATER_SHA"
```

Allow 45 minutes on a fresh hosted ARM64 runner with the same release pair as `--build-supervised-front`. The harness upgrades with `--console`, checks the exact two published ports and connects from the host to `127.0.0.1:18375` under a console tab's name. Every panel must answer or give the wait that `panels.json` allows a young pool. One function of each denied group must exist on the pool engine and be refused. The client tries to observe every function the pool has and may only succeed on the engine's worker changes. It then connects as `pools`, `gateway`, `secrets` and the vault backend, registers their function ids and stays connected across several serving checks. The pool's registrations must keep their owners and the supervisor must see no fault.

One client stays open through writer exit 81 and must read the replaced pool without being restarted. The checks repeat on the new generation. After the Gateway container is killed, a new connection must be refused. A final start without the option must leave the port unpublished.

Install a browser first: `pnpm exec playwright install --with-deps chromium-headless-shell`. The harness installs the release's own console, checks that its container has no mount, secret or right and that the kernel refuses it every port but its two, and opens the Models page as the unprivileged runner. The page must show the pool's state, balances (or that there are none yet), gauges, health, Claude limits, usage, tools and the forecast's button, and ask nothing of any other address. The planning notice appears only when there is something to say. Another website's request and connection must be refused. In the image, a check confirms that the confined console has its two ports and ordinary TCP, and nothing else. The console is then killed while a model answers: the answer must arrive, Docker must start the console again and the open tab must read every panel again. The same tab must do so after the writer replacement, and prints the seconds since the new pool was ready. Pictures in light and dark, wide and at phone width, go to `/tmp/console-pictures`. The run prints the console's memory peak. At the end the earlier release serves while the later console waits beside it.

On a development machine, `node examples/pool-runtime/managed/tests/console_page.mjs [picture folder]` opens the same page, kills the console and replaces the pool, with the stock console, the pinned engine, Gateway's own page and checks, and made-up figures. It takes about half a minute and uses no container.

On a development machine, prove the same access list and all three checks against the pinned engine with `node examples/pool-runtime/managed/tests/console_engine.mjs`. It takes the frozen engine entry, moves it to free loopback ports in a temporary home and runs Gateway's real checks and the supervisor's own reading of the engine. It needs Python 3.10 (`PYTHON` names one). The pool's workers are stand-ins and no container is involved.

### Check the provisioning port

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-supervised-front-provisioning "$EARLIER_SHA" "$LATER_SHA"
```

Allow 45 minutes on a fresh hosted ARM64 runner with the same release pair as `--build-supervised-front`. The harness upgrades with `--profile supervised-front --console --provisioning`, checks the exact three published ports and connects from the host to `127.0.0.1:18372`. Every path must give 401 without the bearer or with a wrong one, and 404 with it outside Users and Groups. The harness then deletes the synthetic person and groups, creates them anew and changes each. That person signs in and completes one synthetic turn. After a deactivation through the port their key must be refused without a turn, also once they are active again. Access's port 39871 must be closed to the host, on loopback and on the project bridge.

The writer then exits with 81. All checks repeat on the replacement at the same address with the same bearer. Three more starts follow: six services with `--provisioning` alone, the same release without the option, and the earlier release. The last two must publish nothing.

### Check capacity after four complete UTC weeks

Run these commands on **separate fresh hosted ARM64 runners** with the same release pair. The first exercises supervision and shutdown. The second exercises the figures, one automatic writer replacement and a missing quarter. Allow 45 minutes per runner.

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-supervised-front "$EARLIER_SHA" "$LATER_SHA"
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-supervised-front-weeks "$EARLIER_SHA" "$LATER_SHA"
```

The second run covers Codex only. It prints one UTC midnight six to thirty hours before setup and uses that weekday as the start of the policy week. The four weeks ending there fit Ledger’s 30-day write limit even across midnight. The run fails if the database clock disagrees about that range. UTC has no daylight saving changes.

The predecessor enrols three synthetic people through SCIM. With the writer stopped, the fixture checks the Access digest, shifts the enrolment timestamps together so the last change lands at the start of training, and saves the digest from Access’s own history query. SCIM uses the database clock and cannot backdate a change. Watch’s collector writes 40,320 regular minutes with its own aliases, encoding and order proofs. Only the collector sees a historical clock. Ledger records 48 turns and seals 2,688 quarters without claiming individual usage witnesses. The packaged monitor saves a reference subscription and a synthetic price that is two days old. An old price hides costs only, so both panels must still show their figures.

Each of two accounts spends 925 of its 10,000 weekly basis points on six days, and 2,300 of its five hours each time. The readings come as a real pool records them: up to 71 seconds old, with dates that move until the first use. Around each debit they also carry a Gateway booking, which the next answer gives back. It must not change a figure. Weekly demand is 11,100 out of 20,000. Whole percents can hide one more in each of the two periods that an account has in a calendar week, so the plan counts 11,500 and the dial shows **about 42% spare**. At a 20% reserve each account supplies 8,000 points. The week alone needs **at least two accounts** for three people and **at least three** for six. There is no exact number, because Codex has [a five-hour limit](../../../../../workers/watch/README.md#large-requests-within-five-hours) here. The app checks both stages and the four-week gauge through Gateway, then repeats on a fresh capture after writer exit 81. With the writer stopped again, the fixture deletes one populated seal from the newest closed week. The three weeks before it are still complete and hold the same use, and each of them holds the last answer of one period per account instead of two. So the plan counts 11,300 there and the dial now says **at most 43% spare**, since whatever the damaged week used can only lower that. The least stays the same.

Add a dashboard read to [panels.json](panels.json) with its team function suffix and optional input. Registration and app calls use the same list. Repeating an entry exercises a refresh. Set `waiting` to the one failure code a young pool may answer with. Subscription balances need a capture from the last quarter-hour close, which can predate the pool. The harness accepts `waiting` from them only while the database holds no such capture.

## Check the ordinary Gateway in managed mode

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-with-gateway "$EARLIER_SHA" "$LATER_SHA"
```

Allow 45 minutes. The later archive must declare `"managedGateway": true` beside `automaticWriterRestart` in its verified release manifest. An earlier release without the key prints “managed Gateway not asserted” and still runs as the original pool and rollback. The declaration means the packaged Gateway accepts `GATEWAY_MODE=managed` and implements handover. It makes no claim about starting it from the archive or following a replacement.

This is a harness arrangement, not an operator instruction. The default six-service supervisor refuses a Gateway registered on the pool engine. A second loopback manager runs on the same disposable VM. With the real socket mounted and the second manager missing `pools::status`, check the live and ready probes and a device start. Then a test worker relays only status reads to the pool engine. The same Gateway must become ready. Treat the VM and those reads as trusted. Verify the listed app-only panel registrations separately. Reading the panels requires the console and its own trusted connection. Only a current successful status read and a verified socket let traffic through. The ordinary Gateway image runs its own entry point as 10003:10004 with the task socket volume read-only at `/run/managed`. Pools runs as 10002:10004. Both check the peer on the connected socket. The listener speaks HTTP. A loopback TLS fixture serves the CLI command dispatcher with a test browser and memory keychain.

For byte comparisons and interrupted exchanges only, the Gateway expects a separate test listener as 10010:10004. Its client runs as 10003:10004 on the real writer mount. It compares each complete control reply with the same public response, including successful and refused operations. The lost-reply case consumes the writer reply before closing the test socket without sending headers. Pause the disposable Access process during one verification to observe the complete writer refusal. Check the local retry indication before and after writing a model request, discovery request and WebSocket handshake. Only the synthetic provider handles model requests. Its turn count, recorded attempts and routing adjustments distinguish a retry from a single dispatch. No external quota or invoice is measured.

The exercise checks sampling after a disconnect, stops the Gateway and confirms the same writer still serves direct peers. It then reinstalls the earlier archive, verifies a fresh generation and checks another regular sample.

## Check the serving grace on a second host

To add only the serving grace exercise to the default run, use the following command. The later release must support serving grace and the task stop marker. The runner also needs util-linux, a private mount namespace and Linux process descriptors.

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build-with-grace "$EARLIER_SHA" "$LATER_SHA"
```

The default exercise ends with the refused start and a blocked host. The combined exercise then installs the later release with a fresh engine, inputs, control root, task and PostgreSQL cluster in a separate mount namespace on the same disposable runner. The first host stays blocked. Neither block is acknowledged.

The second host freezes its own PostgreSQL processes after a fresh lease grant. A 10-second freeze must withdraw readiness, recover the original writer and generation within the 20-second serving check and pass the socket and competing-writer checks again. The second freeze lasts until the launcher reports grace expiry. The harness times the real serving check from entry through return. It holds a Linux process descriptor for the Pools worker across both freezes. The same process must be alive when the launcher reports its decision and gone after shutdown. A final confirmed connection failure permits `database_grace_expired`. An inconclusive timeout permits only `readiness grace expired`. An earlier writer exit fails the proof. At grace expiry the harness sends TERM to the task wrapper, checks for its stop marker and resumes the cluster. The host must retain the serving failure and a blocked restart decision with no launch. The cluster resumes even on failure. Verify cleanup and the second blocked host, then confirm the first control record is unchanged.
