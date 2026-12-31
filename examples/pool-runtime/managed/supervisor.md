# Supervise a private managed pool

This Linux launcher takes a prepared Docker Compose base and local images. It starts one private task up to a verified Pools generation. It leaves Gateway stopped and publishes no ports. The images, private storage, database, vault grants, egress and independent monitor are prerequisites. The historical two-container release cannot be used as the base.

## 1. Check the release

Use a dedicated trusted Linux Docker host with the Docker Compose plugin, POSIX ACLs on tmpfs, Python 3.10 or newer and this repository's pinned Node and installed dependencies. Run as the host administrator with a trusted PATH and local Docker daemon. The launcher assigns numeric file owners. Use the same UID mapping inside containers and on the host. No user namespace remapping. Keep the checkout, base file, images and parent directories immutable to the services. Use a private tmpfs for task files.

Provide a self-contained base file with exactly the services below. Use literal settings and images pinned by digest. Preload them on the host. No build, profiles, fixed container names, restarts, deployments, port mappings, supplementary groups or shared PID namespace. Set `read_only: true`, `cap_drop: [ALL]` and `security_opt: ["no-new-privileges:true"]` on each service except Pools, which gets them from the [overlay](compose.yaml). Use an init process and the normal TERM stop signal. Keep diagnostics private. Only the administrator may reach the engine. The controller never puts the Docker socket inside a container.

| Service | Supply in the base and image |
| --- | --- |
| engine | Run as 10001:10001. Start the frozen iii Compose project with [both loopback managers](README.md#release-a-frozen-workers-name), state, cron, worker-backed secrets 0.2.6, the chosen backend, tailscale and Events in admin-only mode. Set Events' key path to `/identity/admin.key` and its data directory to private persistent storage. Keep the vault, master key, bootstrap, configuration and egress inputs private to their services. Supply the iii CLI on PATH. No Access, Ledger, Watch, Pools or Gateway child. |
| proxy | Provide `/bin/restrict` and `/bin/pool-proxy`. No network. |
| pools | Set `POOL_NAME` through the launch argument. In the base set `POOL_SECRETS_BACKEND` and `POOL_CONSOLE_ORIGIN` in the environment. The image comes from `POOLS_IMAGE`. Keep the default 30-second lease and five-second renewal. |
| access, ledger, watch | Three separate services running as 10001:10001. Use Access ports 39871 and 39872. The launcher enables offline Ledger maintenance and uses Watch's reporting zone for Ledger and Pools. |
| gateway | Provide the ordinary image for the layout check. Keep its existing public endpoint out of this project. |

The installed launcher supplies the engine inputs automatically. For a custom base, the launcher supplies `POOL_EVENTS_FAILURE_MODE=redacted`. If the backend is `onepassword`, also set `POOL_ONEPASSWORD_FAILURE_MODE=redacted` on the engine service in the base. In the frozen iii Compose project set `III_EFFECT_FAILURE_WIRE_MODE` on Events to `${POOL_EVENTS_FAILURE_MODE}` and on OnePassword to `${POOL_ONEPASSWORD_FAILURE_MODE}` without defaults. Keep that variable off the engine itself and leave other children unchanged. Preflight checks the engine inputs. It cannot inspect a custom image's internal mapping.

Each Node service except the engine and Gateway runs its own packaged worker at `/opt/pool/worker/dist/index.js` with Node on PATH. For proxy and Pools include Python 3, [run_socket.py](run_socket.py) and [socket_access.py](socket_access.py) under `/opt/pool` and [supervise.py](../supervise.py) at `/opt/supervise.py`. Pools also needs the Linux peer helper at the path in the [layout](README.md). The launcher sets the entry points, socket paths, role files and health mounts. Reserve `/identity`, `/private/pools.dsn` and `/run/pool` for those mounts on the managed workers. No extra bind mounts outside the engine. Use long-form engine binds with `bind: { propagation: rprivate, create_host_path: false }` so missing host files stop startup. Preflight refuses other bind options. Keep optional capture, sampling and upload settings off unless separately provisioned.

## 2. Stage the inputs

[Initialize the database and migrate any older grants](database.md) through step 2. Keep the database owner file off the runtime host. Set `INPUTS` to a canonical absolute directory owned by the host administrator, mode 0700. Stage these regular, single-link files there, mode 0400 or 0600, owned by that administrator. No symlinks. Do not use shell tracing or put credentials in the environment.

- `writer.dsn`, `watch.dsn`, `ledger.dsn` and `tools.dsn` contain the four corresponding runtime URLs from the database guide. Use the exact login names from the database guide and the same host, port and database path for these four URLs. The host and containers must reach the same database. A loopback address inside the engine network is different from host loopback.
- `access.json` is the [Access configuration](../../../workers/access/README.md) with the Access login in `databaseUrl`. The launcher takes the enrollment grant login from that file. For administrator sign-in, register `http://127.0.0.1/callback` with any port at the identity provider. If it accepts only exact addresses, set `adminCallbackPort` in the policy and register `http://127.0.0.1:<port>/callback` with that port, for example `http://127.0.0.1:28741/callback`. See [Fix the administrator callback port](../../../workers/access/README.md#fix-the-administrator-callback-port).
- `watch.json` is the [monitor configuration](../../../workers/watch/README.md). `watch-alias.key` holds the original 32 binary bytes used during database initialization.
- `accounts.json`, `egress.json` and `routing.key` are the [managed pool inputs](../../../workers/pools/README.md#configuration). Keep the routing key stable. `vault.key` is the [proxy's persistent envelope key](../../cliproxy/README.md), distinct from the routing key. Write each key as exactly 64 lowercase hex digits without a trailing newline. The proxy reads every byte of `vault.key`. Confirm the backend contains the correct records with exclusive grants to Pools before launch.

The launcher copies inputs into a new task directory, mounts separate read-only files for each role and generates a fresh owner UUID, Events signing key and proxy key. It does not change vault grants or run the owner installation.

## 3. Start one task

Run as root. Both start commands share one nonblocking host lock, regardless of the pool name, release or task directory. Reserve `/var/lib/managed-pool` on persistent local storage with a physical, root-owned parent. The launcher creates the directory with mode 0700 and keeps `host.lock` and `control.json` there with mode 0600. Keep this directory separate from the release, inputs, task and every service bind. Use explicit binds for persistent engine storage and tmpfs for its scratch space. Only the three socket volumes in the overlay may be named volumes. Keep the same Docker daemon and client configuration through recovery. Never replace the lock file or delete the directory to unblock a start.

Each start gives only Pools a read-only `/identity/supervision.json` through `POOL_SUPERVISION_FILE`. The launcher writes the file with mode 0400. Do not supply it in the base. Its run sequence and launch ordinal identify the attempt in the private writer snapshot. An explicit start has ordinal zero and no predecessor. Keep any predecessor identity private.

The host matches the snapshot to the original Pools container, run, launch ordinal and verified generation. It needs a serving observation before accepting terminal evidence. A missing, inconsistent, future or older-than-30-second final observation cannot establish why the task stopped. A stop request remains separate from the first fault. These checks do not change readiness, clear a lease or start a replacement.

The lock protects one dedicated host. Keep other hosts fenced from its stores and use the launcher for every start. A database lease cannot exclude an old process from the vault or engine files. A busy lock refuses immediately. Even after a reboot, an active or blocked record requires [manual reconciliation](#5-reconcile-a-blocked-host).

From the repository root set `BASE` to the prepared base file, `POOLS_IMAGE` to the Pools image including its digest and `POOL_NAME` to the installed pool. Choose an unused absolute `TASK` path under a trusted, administrator-owned directory on private tmpfs. Use letters, digits, dashes, underscores, dots and slashes only. The last directory must not exist.

```sh
export POOLS_IMAGE
python3 -IBS examples/pool-runtime/managed/launch.py \
  --base "$BASE" --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME"
```

Record the printed project name. Expect confirmation of the private inputs, socket declarations and shared audit table. The supervisor runs the [two-login check](database.md#3-verify-both-audit-producers-before-startup), verifies the installed Watch alias key and pool name, then starts engine dependencies and waits for their registrations. It checks proxy ACLs and liveness before starting Pools. Only Pools can acquire the writer lease. After recovery, the expected intermediate state is `access_unavailable`. Both socket checks and the task's own live lease must pass before Access starts.

After Access and Pools report ready, the launcher runs the three [remaining grants](database.md#4-finish-grants-after-first-startup), then starts Ledger and Watch. These commands are safe to repeat. No manual startup grant step is necessary. Each new generation requires a successful Ledger maintenance run. Before admission the launcher checks that Pools, Access, Ledger, Watch, Events and the selected OnePassword backend each own both their `::status` and `::failure-detail` registrations. It also checks that `events-recorder` owns both `events::on-log` and `events-recorder::failure-detail`. The second registration confirms the redacted failure format at startup. The launcher never reads failure details or requires that registration during serving. Each startup wait on an explicit start allows 180 seconds. An automatic replacement has 180 seconds in total. A failed step unwinds every attempted start.

Expect `Managed pool ready at generation N. Gateway remains stopped.` Keep the process in the foreground. The supervisor checks the task owner, generation, service processes, registrations and readiness repeatedly. The private `ready` file records the last confirmed readiness of this generation. It never grants a lease or permission to send traffic. A killed supervisor may leave that file and its children behind. Check the supervisor independently. Never use personal processing as a fallback.

After startup, an otherwise healthy managed pool tolerates a single PostgreSQL pause of up to 10 seconds, including a pause as Ledger opens its scheduled maintenance connection. The writer suspends work while it reconfirms its lease. Ledger retries the connection and, if a maintenance run still fails for a reason that can pass, starts new runs within seconds. The launcher allows up to 20 seconds for serving checks to recover, counting from the start of the first inconclusive check. That includes the pause, retries and probes. Partial recovery does not reset the clock. Two pauses close together have not been tested.

If the writer cannot verify a key or is suspended, a new inference request can get HTTP 503 with `Retry-After: 1`. Keep the same key and retry after the indicated delay. The same key worked after recovery in the pause tests. A request already in admission can wait for the database. In all four 10-second tests it completed once, with one send to a stand-in provider and one usage record. There was no duplicate entry to charge. The tests did not check a real provider bill. If a connection closes without a result, check the outcome before resubmitting.

The default is `POOL_DB_PAUSE_MS: "10000"` with a 30-second lease and a five-second heartbeat. Set `POOL_DB_PAUSE_MS: "0"` in the Pools service's base Compose environment to stop the writer on the first failed heartbeat or final ownership check and the launcher on the first failed serving check. Only those two values are accepted. Neither setting changes preflight, startup or shutdown.

During serving, a check without an answer, an inconclusive generation read or a transient readiness failure removes `ready`. For the generation read, an open pool first tries again, as described below the table. The launcher retries after one second, limiting each probe to the remaining time. It restores the file only for the same live generation with Pools, Access and Ledger ready and all required services and registrations present. The generation check and Access read the lease without a lock while serving, so they do not wait when the database is slow to commit. They prove nothing about a request: each one still takes the lock.

| What a check brings while serving | What the launcher does |
| --- | --- |
| No answer: a command takes too long, exits with an error, cannot be started or prints something that is not JSON. This covers `docker inspect`, every call to the engine and the generation check. For `docker inspect` and the generation check, odd output without an error is an answer. | Closes at once, repeats, ends the task after the 20 seconds |
| Pools, Access or Ledger says that it is not ready, or the generation check says that the database is away or cannot tell | The same. An open pool tries the generation check twice before it counts as away, unclear or too late, see below. While something [outside the pool](#wait-for-something-outside-the-pool) is away, or its [usage records](#wait-for-the-usage-records) need a repair, it waits longer |
| A worker is not registered with the engine: one of the engine’s own (`state`, `cron`, `secrets`, `tailscale`, `events`, the secret store’s), or Pools, Access, Ledger or Watch while its container runs | The same. Nothing outside the pool makes it wait longer |
| An exited, restarted or paused service, a function that the wrong worker serves (without `--console` only `watch::status` is checked for that), a changed or lost generation, a draining or stopped writer, or an answer with the wrong content | Ends the task at once |

The generation check is the only one that gets a second try. Each try starts a new program, which looks up the database’s name and opens a connection of its own, so one lost packet can fail it while the pool still holds its lease. While the pool is open, a second program therefore starts after 2.5 seconds, unless the first one has found the lease by then. A name server that restarts on this host is usually back by that time. The first good answer counts: then nothing closes, and nothing is said or recorded. If neither finds the lease, admission closes. A command that fails, a lost generation or an answer with the wrong content counts at once, but a second program that breaks says nothing about the first. Both share the seven seconds that the check always had. When only this check fails, the second try can therefore delay the closing, up to those seven seconds. A real outage usually shows in the answers of Pools and Access before it, and they close admission without a second try. There is one program per round while the pool is closed, when the round has less than those seven seconds left, and always with `POOL_DB_PAUSE_MS: "0"`. The writer keeps its own check of the lease every five seconds.

A container that was removed makes `docker inspect` fail, and a refused database login or an unknown database name makes the generation check fail. Both therefore end the task after the 20 seconds, with admission closed. With `--console` the launcher also reads Gateway’s registration. If only that reading fails, nothing closes, because Gateway’s own supervisor checks it.

For a command that fails, the launcher prints `A serving check got no answer` every time, with the service (`inspect` or `database` for those two checks) and the exit code, `not started` or `no JSON`. The host history records `command_failed` for the first failure of each service until the pool serves again. Its stage is `inspect` for the containers, `database` for the generation check and `serving` with the service that was asked for the rest. When the pool serves again the launcher prints `Every serving check answers again` and records `task_ready`. The outside reader never names a service from `command_failed` as the first fault.

For every other look that closes the pool, the launcher prints one line, such as `Admission is closed: Pools is not ready (starting), Access is not ready (this look took 1.6 s).` It names everything that look found, always in this order: the containers, the list of workers, Pools, Ledger, Access, the lease (the generation check above). If the look at the containers or the list of workers gets no answer, the rest is not asked in that look. What a later look finds in addition gets a line of its own, and nothing is said twice until the pool serves again. A check that only had the rest of the 20 seconds is not blamed for running out of time. If nothing else explains the closing, the line says `the time ran out during` that check. The host history gets one row for each of these findings, and the checker adds an `explanation`:

| Cause | Stage and service | What closed the pool |
| --- | --- | --- |
| `readiness_lost` | `detection`, with `pools`, `ledger` or `access` | That worker said that it was not ready. Only the terminal has the reason |
| `generation_unverified` | `detection` | The database could not be used, or the lease could not be read. Only the terminal says which |
| `command_timeout` | `inspect`, `database`, or `detection` with the service that was asked | The look at the containers, at the lease or at that service took too long |

Such a closing is often over in seconds. It counts neither as a replacement nor for or against one, and the outside reader sends no message about it and never names its service as the first fault.

The engine starts a crashed worker of its own again, usually within two seconds, and the other four reconnect by themselves. Until then the launcher prints `Not registered with the engine`, with the names, at every look. The host history records `registration_missing` once for each until the pool serves again, and the checker adds the name as `worker`. The pool opens again only after one look found every worker registered and everything else in order. The launcher compares names, not connections, as for a crash between two looks, which it never sees. Such a gap never counts as a database outage or as a reason to wait for something outside. The engine gives a worker five new starts, and a full set again once it has run for a minute. One that crashes faster stays away, and the grace runs out. One that crashes more slowly closes the pool for seconds each time, and the [outside reader](outside-reader.md#what-it-says) reports the third time within an hour.

On a readiness timeout the foreground launcher prints `Readiness grace expired. Admission remains closed.` while it checks whether the same writer can resume. If it cannot, the launcher prints `Managed task failed during serving: readiness grace expired`. If the final generation check positively identified a database connection failure, or a database that takes no writes, it prints `Managed task failed during serving: database_grace_expired` instead. Host history records these outcomes as `readiness_grace_expired` and `database_grace_expired` respectively. A subprocess timeout or cancelled query alone cannot identify the cause. A lost or changed generation ends serving immediately with `generation_changed`. See [Observe and stop](#4-observe-and-stop) for shutdown and the writer exit table.

With the allowance enabled, a missed five-second check suspends new work. A busy writer may finish a database transaction that passed its entry fence. It checks its generation and expiry again before committing. Only a renewal of the same generation can resume work. The heartbeat uses its own database connection and retries after 250 ms. A confirmed loss stops the writer immediately.

A longer pause can end the writer. It stops after 15 seconds on an unresolved admission or after 25 seconds without a confirmed lease, measured from the start of the last confirmed acquisition or renewal. Work already near either deadline can stop the task during a shorter pause. Check the [automatic replacement criteria](#automatic-replacement-after-a-serving-fault). A stop request, missing proof or a failed replacement requires a person to verify shutdown and [reconcile a blocked host](#5-reconcile-a-blocked-host) before starting a new task.

A paused stream can stall until confirmation. While suspended the writer refuses new inference requests as unavailable and private vault requests as denied. It tracks at most 1,024 calls including vault work. Excess calls get the same refusal. This does not extend client deadlines. Check the outcome of an interrupted credential change before doing anything else.

### Wait for a writer with too much to do

Far more requests than a pool is meant for can keep the writer from answering in time. It then says `busy`, if it decided on a request within the last five seconds or whoever has waited longest without any decision has waited no longer, its lease is sure, it can record usage and nobody has stopped it. Decided means that a booking or a settlement was saved, or that the accounts were found full under the lock. It still serves then, so the pool stays open for up to ten seconds after the first such look, and one slow look refuses nobody. If it goes on, the pool closes, which mostly helps within seconds. The launcher gives such a writer 60 seconds before the ordinary 20 begin, 80 in all (up to 15 more while the check of the way out has not answered yet), as long as each look finds everything else in order: the containers, the registrations, the lease and its generation, Ledger, Access, and a fresh report of this writer without a fault, a stop or something outside the pool that is away. Anything else acts as usual, also in the middle of the wait. A look that hears `busy` first goes on to the lease, so a lease that is gone closes the pool a few seconds later than without that word. No request gets through meanwhile for that: each asks for the lease itself. The 60 seconds come back only once a look has found the pool ready again.

The launcher prints `Admission is closed: Pools is not ready (busy)`. If you see that often, too much is asked of this pool. `ownRefusals` in the private report shows whether it is one person. If a slow look says `starting` instead, `pools.notOnlyBusy` in the private `pools::status` event says why it was not put down to the load: `idle`, `stuck`, `lease`, `usage` or `stopped`.

### Wait for something outside the pool

When the office route, its address check or the secret store is away, the pool refuses requests, stays up and serves again by itself. After the route returns that takes seconds. If the Tailscale worker never noticed that the line was gone, it can take ten seconds, and about half a minute if the worker itself left the questions open. If the page at `check_url` was away for longer while the line was fine, it can take ten minutes: the worker probes the exits with the same page, takes one out after `probe_failures` misses in a row and keeps it out for `switch_back_minutes`. The pool then names `office_route`, also after the page is back. The store is asked again up to five minutes apart. After a request limit it takes longer: 1Password’s worker tries again after the time that 1Password named, or ever more rarely, up to an hour apart, if it named none. The pool needs no restart, no replacement and no new sign-in, however long that takes. After 20 seconds the launcher prints `Waiting for something outside the pool` and the host history records `checking` at stage `serving`, with an explanation in the checker’s output.

The launcher first prints `Admission is closed: Pools is not ready (starting)`, because it cannot know yet that this will be a wait. The line about the wait follows after 20 seconds.

The pool waits only while everything else is in order. Every look, about five seconds apart, checks the containers, the registrations, the lease and its generation, Access, Ledger and the writer’s own fault report as before. A failure there acts at once or after the ordinary 20 seconds. The writer’s answer counts only from this launch and generation, while the writer has reported no fault. Its file must be at most 12 seconds old and the Tailscale worker’s answer in it at most 40. The checks run in order: the grant feed and the route, the vault’s records, the proxy’s accounts. What comes after the missing one is checked again only once that is back. The pool never opens without it. Time without that answer uses up the 20 seconds. Only time between two answers in a row gives a quarter of itself back, so an answer that comes and goes cannot keep a broken pool waiting. While the Tailscale worker is still fetching the page, up to 15 seconds are not counted, once until the pool serves again. A pool that is broken in just that moment therefore stops after about 35 seconds instead of 20. A stop works at any moment.

- **The writer fails during the wait** (exit 81 or 82), or the database is away for about 20 seconds: the pool is [replaced](#automatic-replacement-after-a-serving-fault) as usual. The new writer cannot become ready without the route and the store. If they do not return within the three minutes a start has, the launcher records `restart_exhausted` with `startup_timeout` and stops. Restore them, then [restart by hand](#restart-by-hand-after-a-crash).
- **Name lookups fail on the host:** the address check gets no answer, which the pool would wait for, but the lease check cannot find the database by its name either, and that wins. The task ends after about 20 seconds and waits for a [restart by hand](#restart-by-hand-after-a-crash). If the writer lost its database connection too, it ends by itself first. The pool is then [replaced](#automatic-replacement-after-a-serving-fault) if the name is found again when the lease is checked, about 30 seconds later. A resolver on the host that keeps answers bridges short failures.
- **A start without the route or the store** fails after three minutes, as before.
- **The store refuses the pool’s token:** write the new token into the existing file, for 1Password `bootstrap`, for example with `cat new-token > bootstrap`. The store’s worker reads it before each use, and the pool serves within about five minutes. A file put in its place, as many editors do, is not seen until the next start, because the container keeps the old one.
- **Something of the pool’s own is wrong beside the store,** for example another reader of a record or a proxy that does not answer: the pool stops after the ordinary 20 seconds. So it does if the store’s worker is not set up. If that worker stops answering, or needs more than 15 seconds to say how the store is, the pool stops within about ten minutes, since it is asked up to five minutes apart and one missed answer is allowed. If only the accesses have ended and every record still counts, it says that it is ready instead and answers with 503. If it says that the store is back but no record can be read, the pool stops after about eleven minutes: 1Password’s worker can be wrong about that for ten.
- **An account is signed out or its record changes during the wait:** the wait goes on. The account serves again only as after any sign-out or change.
- **With `POOL_DB_PAUSE_MS=0`** the pool does not wait. It stops at the first failed check. Ended accesses alone are no such failure there: it stays up, answers requests with 503 and says that it is ready.
- **During every wait** sign-outs, members’ sign-ins and changes to their keys are refused too, until the pool is ready again.
- **A route node that is signed out of Tailscale, or a route daemon that hangs without ending,** looks like a route that is down. If the office line works and the message stays, check the node’s sign-in first. Otherwise stop the pool and start it again.
- **The host’s clock is set** during the wait: the wait goes on and its end is recorded. As at any other time, [the writer’s report is silent](README.md#when-the-hosts-clock-is-set) until a clock that was set back has caught up, and so can the host record be. Automatic replacement reliably survives only a step of a few milliseconds. After a larger one, in either direction, count on it only again after the next restart. Let the time service slew the clock.

### Wait for the usage records

The pool checks its usage records every second and takes no request that it could not record. If the check keeps failing although the database answers, only a repair ends that. The pool then refuses requests, stays up and serves again by itself, usually within ten seconds of the repair. After 20 seconds the launcher prints `Waiting for the usage records` and the host history records `checking` with service `ledger`, with an explanation in the checker’s output. After a minute the [outside reader](outside-reader.md#what-it-says) says what is wrong. A lock that ends sooner causes no message.

**What to do, also at night:**

1. Leave the pool running. Do not restart it, unless the table says so. **After a repair in the database it can stay closed for up to 16 minutes** and still come back by itself. Do not restart it in that time.
2. Delete and change nothing in the pool’s database. What the pool recorded is kept there. Records that wait for more than 30 days expire.
3. Read `outside` in the [private report](#monitor-the-task-and-stop-it) and find its `state` here. If it names nothing any more, the writer is well again and Ledger has not tried again yet: wait.

| `state` | What is wrong | Who can repair it, and how |
| --- | --- | --- |
| `usage_database` | PostgreSQL refuses what the pool has to write: a table is locked, a right or a table is missing, or its disk is full. | Whoever runs the database. Look for a lock with the query below, then at the database’s own log. A new writer meets the same refusal, so a restart does not help and may leave the pool down. If neither shows anything and the pool is still closed after 16 minutes, its own writer may be at fault: then [stop the pool](#4-observe-and-stop) once and start it again with a fresh `TASK` path. |
| `usage_record` | One record is damaged, or contradicts what the database already holds for the same answer. It holds back all later ones. | Whoever looks after this release. There is no safe repair by hand, because the record can stand for a real answer. A new writer meets the same record. |
| `usage_quarter` | The database and the pool’s writer disagree about a quarter hour that has to be closed. The database holds another result for it, has moved to another quarter hour, or lacks a table that says which quarters are open. | Whoever looks after this release. There is no safe repair by hand. Do not restart: a new writer may refuse to start, and then the pool is down. |

The last two do not happen by themselves as far as we know. Say whether anybody changed the database by hand or restored a part of it.

This lists the sessions that others wait for. The pool’s writer waits up to 12 seconds, then pauses for five, so run it a few times. Ask the owner of such a session to end it. Never end a session of the pool’s own logins. If the list stays empty, look into `pg_prepared_xacts` too: a prepared transaction can hold a lock without a session.

```sql
SELECT DISTINCT holder.pid, holder.usename, holder.application_name, holder.state, holder.xact_start
FROM pg_stat_activity waiting
CROSS JOIN LATERAL unnest(pg_blocking_pids(waiting.pid)) AS blocker(pid)
JOIN pg_stat_activity holder ON holder.pid = blocker.pid;
```

- **The price of waiting:** nothing gets in, administrators included. Until the pool serves again nobody can take an account or a person out through it.
- **A busy pool’s writer can end instead of waiting.** A request that starts or an answer that ends needs the same tables. If PostgreSQL refuses that too, because a table is locked for 12 seconds or a right is missing, the writer stops with a fault. An answer that could not be recorded then counts as interrupted, without its tokens. The pool is [replaced](#automatic-replacement-after-a-serving-fault) as usual. If the new writer meets the refusal as well, the pool stays down for a person.
- **Still checked at every look:** the containers, the registrations, the lease and its generation, and Access. A failure there acts as usual, and an unreachable database keeps its own 20 seconds and its own outcome. The office route, the secret store and the accounts are looked at again only once the records are in order.
- **Ledger can meet the same refusal of PostgreSQL.** If Ledger is unavailable while the state is `usage_database` or `usage_quarter`, the wait goes on, also for up to 16 minutes after the repair, because Ledger may try again only at its next quarter hour. In every other case an unavailable Ledger ends the pool after the ordinary 20 seconds.
- **A failure during a planned stop or a start** begins no wait, and an outage of the database none either. Neither does one with `POOL_DB_PAUSE_MS=0`.
- **An earlier release** does not know this wait and stops after the ordinary 20 seconds. Its outside reader, reading the history of this one, only says that the pool has not been serving. If it takes over in the middle of such a wait, it starts its own record anew, and a message that was not sent yet is lost.

### Optional sampler inputs

For the [packaged sampling procedure](release.md#turn-on-minute-sampling), start the first generation with `--snapshot-only`. Only the proxy receives `POOL_PROXY_SNAPSHOT=1`. The writer performs the normal active inventory probes. The supervisor applies `grant-sampling` after startup. Sampling stays off. The launcher sets `POOLS_SAMPLING_MODE` on Pools alone. It selects `snapshot_only` for this step, `expected` with sampling inputs and `off` with neither switch. After the writer confirms either inactive mode for the current lease, Watch reports `sampling: "not_configured"` and the mode in its own heartbeat. Keep checking the heartbeat age and delivery status. The packaged draft command uses the running Pools container and writes a private file for review. Use the project name printed by that supervisor. A source checkout alone does not supply the installed command.

After review, use `--sampling-inputs` on a fresh replacement. The two switches are exclusive. Without either, both passive snapshots and sampling stay off. After automatic replacement, use the [active sibling as `TASK` for sampling](release.md#after-an-automatic-replacement). Keep the original observer mounts. From the release root check the current task with `node commands/sampling-status.mjs "$TASK"`. Require a fresh regular capture after readiness. The packaged services do not expose logs.

Stage `sampler.dsn` for `pool_sampler` using the same database host, port and path as the writer, and the operator-reviewed `expected-inventory.json` beside it. With the switch, the launcher reapplies `grant-sampling` before starting any service. Only Pools receives `POOLS_SAMPLER_DATABASE_URL_FILE`, `POOLS_EXPECTED_INVENTORY_FILE` and its private alias copy. Only the proxy receives `POOL_PROXY_SNAPSHOT=1`. The sampler file and inventory are mode 0600. To renew a declaration, atomically replace `$TASK/inventory/expected.json` with a reviewed single-link file owned by 10002, mode 0600. The directory mount lets Pools see the rename. Do not enable these settings separately in the base.

Size CPU and memory from observed peak demand for the chosen route count, including Watch's minute evaluation and the proxy's probes. The legacy task's resource settings do not establish capacity for this layout.

### Engine trace policy

For the [installed release](release.md#execution-traces), the supervisor checks the stored policy before starting iii and checks the running configuration and trace store before first admission on each launch. It does not continuously monitor them. In the operator checker, read `traceCause` and `explanation` on engine events for each launch ordinal. An older checker can read the same history but lacks these explanations.

Before admission, `configuration::get` must return the whole value prepared for this launch. `engine::sampling::rules` must report zero trace sampling without rules and full log sampling. `engine::health::check` must confirm healthy log and metric stores, an empty span store and a disabled archive. `engine::traces::spans` must return a complete empty read including internal activity. A failed read blocks admission. In iii 0.28 the live-span switch and log exporter have no separate status fields. Verify them through the registered configuration. The supervisor writes the validated settings in canonical form before every engine start, including replacements.

- `trace_policy_invalid` means preflight could not verify the entry or the upgrade, or that the entry is missing from a used directory. `trace_policy_unconfirmed` means the effective policy or store could not be confirmed. Keep admission closed. Stop and fence all writers before repairing the verified configuration and reconciling a blocked host. Preserve unrelated settings. Require `enabled: true`, `exporter: memory`, `sampling_ratio: 0`, no `sampling` block, `live_spans: false` and `trace_storage.enabled: false`. Keep `logs_enabled: true`, `logs_exporter: memory` and `logs_sampling_ratio: 1`, preserving log count and retention. Keep memory metrics enabled.
- `trace_policy_migrated` records an explicit upgrade from a predecessor without this policy. If you see `trace_policy_migration_pending` instead, the installer recorded its intent but could not confirm completion. Verify the entry on the stopped host before reconciling. `trace_archive_present` warns once per launch about old storage at `data/observability/traces`. The engine leaves it unattached. Turning tracing off does not erase the archive.
- Without span trees or stored exceptions, use the host stage, service, registration failure and exit for a failed start. For a database pause, check readiness withdrawal, grace expiry, writer freshness and generation history. For provider refusals, check the client response, usage settlements and quota readings. Do not replay a request. Events still records signed audit deliveries, and Watch still samples quota.

**Retire an earlier archive separately.**

1. The host administrator closes admission, fences replacement and rollback, verifies shutdown of all tasks and the engine, and inventories the complete SQLite directory including sidecars, earlier locations, backups and snapshots.
2. The data owner decides retention or authorized disposal. Until then the administrator isolates the entire directory in restricted storage outside every runtime bind and records the checksum, owner, expiry and restore exclusions. Keep Events, vault, configuration and other data intact. Stop on any ambiguity about ownership or location.
3. The administrator verifies the inventory against the isolated copy and checks all active and rollback mounts for the database, WAL and shared memory files. Recheck the disabled archive, empty trace reads and signed log delivery after a cold start. Track backups and confirm disposition with the data owner. Empty reads do not establish erasure.

## 4. Observe and stop

### Read the private host history

From the verified release directory, run this in a second terminal as the host administrator. Keep the JSON output private.

```sh
python3 -IBS managed/signals.py --operator-state /var/lib/managed-pool/operator
```

The supervisor creates `operator/` with mode 0700 under the host lock and replaces `host.json` there with mode 0600. No service receives this mount. Keep the control record separate. The checker reads it locally to verify the run and lifecycle. During shutdown it retries a lifecycle mismatch within the same run five times at 50 ms intervals. A persistent mismatch raises an alarm. It never prints the project identifier. Poll every five seconds, from locked preflight through cleanup. Monitor the supervisor process and the poller independently. The supervisor joins the publisher before releasing the lock. A hung local filesystem can stall that step. Keep the host fenced if the process or its storage stops responding.

- Exit 0 means valid evidence. Check `lifecycle` even then. `fresh_snapshot` reports an active supervisor. Check `task_ready` and the generation before relying on readiness. `terminal_history` retains a stopped or blocked run after its task directory is gone. Alarm on `blocked` and [reconcile](#5-reconcile-a-blocked-host). Acknowledging a block preserves its history. The next explicit start replaces the history.
- Allow up to 30 seconds for the first host record only. During that interval the checker already exits 1 for a missing record. After the first record, alarm immediately if it disappears. Always alarm on a lost process, no reply or any other check failure. Exit 1 covers missing, malformed, mismatched or future evidence and active snapshots older than 30 seconds. Exit 2 means incorrect arguments. A write failure prints a fixed foreground warning with the reason. The current task can still run. Alarm on that warning or `publicationFailed: true`, which stays set for the run even if writing resumes. A host record write failure blocks [automatic replacement](#automatic-replacement-after-a-serving-fault) for the rest of this run. Verify storage, permissions and the task before a manual replacement.
- Track `runSequence` across starts and `sequence` and `checkedAt` (Unix milliseconds) within the run. Alarm on regression. Read `history` in `eventSequence` order. Retain notifications independently, deduplicate by run and event number, and alarm on a gap since the last event you saw. History retains 64 task transitions and reserves 64 separate entries for restart decisions. Eight of the 64 are for [short closings](#3-start-one-task) and the `task_ready` that ends them, so a pool that stumbles all day keeps everything else. Older closings leave the middle of `history`. A gap with at least eight such rows anywhere after it therefore only means that more of them came between two polls, and is no alarm. A short closing shows up with the next heartbeat, within five seconds. `rows` counts each kind of transition within this run. A repeated heartbeat adds no event.
- For a pool that ended, read the first `failure` after the last `task_ready` of that launch and any later `proxy_exit`, `writer_exit` and cleanup failures. A row of a short closing says what was seen, not who is at fault. In a closing with more than eight findings the first ones are missing here. The terminal has them all. `stage` names the operation in progress. `service` names the affected service when known. For `host_not_empty`, reconcile the remaining managed containers. For `host_state_unverified`, restore Docker access and verify cleanup. For `startup_timeout`, check the preceding failed prerequisite. For `symlink_parent`, supply physical absolute directories. For database, audit, scope or grant checks, verify the target and permissions before another start. Keep traffic closed on a lost generation or failed shutdown.
- Release, runtime, origin, limits, engine layout and drain-budget checks can refuse before locking. Read the foreground refusal. These checks and lock contention leave any previous host history untouched.

When a service exits, the supervisor prints `Managed service exit <service> <reason>` after Docker confirms the exit. Keep the foreground output with the host history. The history still records `service_exited` and the service name. An out-of-memory kill takes precedence (`oom`). An unexpected zero exit gives `unexpected_stop` and other unknown codes give `unclassified_exit`. Pools watchdog exits retain their own line. No service logs are needed.

| Managed Access exit | Reason | Check before restarting |
| --- | --- | --- |
| 100 | `configuration_refused` | Private configuration, sign-in addresses in the Access policy, owner file, permissions and database transport |
| 101 | `database_unavailable` | PostgreSQL connectivity, login and permission to read the lease |
| 102 | `lease_refused` | Current writer and unexpired task owner. Never copy another owner's file. |
| 103 | `directory_initialization_failed` | Directory schema, issuer, grants and writer continuity |
| 104 or 105 | `api_port_in_use` or `scim_port_in_use` | Another process bound the Access API or SCIM port |
| 106 | `listen_failed` | Loopback availability and listener configuration |

A service that already exited nonzero also causes `Managed task did not stop cleanly`, even if every other service drained. Keep traffic closed, verify shutdown and reconcile the blocked host before starting with a fresh task directory.

If the proxy fails before publishing its listener, look for a `proxy_exit` event in the same run. The supervisor records a group only after Docker confirms the proxy exited with that code and reports no out-of-memory kill. The event can follow a generic service failure during shutdown. It contains no slot, model, file contents or command output. If it is absent, check the failed stage and verify shutdown before drawing conclusions.

| Exit | Cause | What to check |
| --- | --- | --- |
| 90 | `proxy_keys_invalid` | Verify the proxy and vault key files are readable, correctly formatted and distinct. Never print the keys |
| 91 | `proxy_accounts_unreadable` | Check the mounted accounts file and read permissions for the proxy user |
| 92 | `proxy_accounts_invalid` | Check that the file contains one nonempty JSON array with known fields and the expected types |
| 93 | `proxy_entry_invalid` | Check slot names for duplicates, bucket names, provider, inactive and service flags, and stream limits |
| 94 | `proxy_models_invalid` | Check models, aliases, restrictions, shared buckets and metering against the [proxy guide](../../cliproxy/README.md) |
| 95 | `proxy_listen_failed` | Check the private socket mount and permissions. Verify the old task is gone before preparing a fresh task |

Read a verified Pools exit by `exitCode` and `cause`. A kernel out-of-memory report takes precedence. Exit 137 alone cannot establish it. An unclassified exit, `stop_unverified` or missing evidence needs manual verification. Never release a lease or replay a request based on a status code.

This table covers writer exits only. The prelaunch database probe reports its outcome by name in `cause` and never replaces the writer’s `exitCode`.

| Exit | Cause | What to check |
| --- | --- | --- |
| 70 | `writer_config_refused` | Managed settings, account declarations, egress and limits |
| 71 | `writer_files_refused` | File access, paths, permissions and separate destinations |
| 72 | `writer_identity_refused` | Peer support and identities, owner and key provisioning |
| 73 | `writer_database_refused` | [Lease table or acquisition failure](database.md). Check connectivity, database permissions and ownership. An unanswered acquisition may have committed |
| 74 | `writer_lease_refused` | Acquisition and ownership history. A competing owner is only one possibility |
| 75 | `writer_schema_refused` | Grant or tracking table layout and required history. Check the writer’s tracking group if available |
| 76 | `writer_recovery_refused` | Recovery of the account journal, grants, routing and usage. Preserve the existing stores |
| 77 | `writer_listener_refused` | Socket availability, permissions and listener startup |
| 78 | `writer_database_config_refused` | Writer database address |
| 84 | `task_stop_requested` | The wrapper received a stop and either failed to save the marker or saw writer exit 81 or 82. Keep admission closed and [check the stop result](#stop-result) before a manual start |
| 130 | `forced_stop` | A second TERM or INT during drain can lose the final writer snapshot. Verify shutdown and reconcile |

In a `writer_exit` event, `writerSequence` identifies the final observation verified against the serving run, generation and container. If it is null, the writer's `firstFault` and `writerStopRequested` are unknown. Even with a verified final observation, an absent fault cannot rule out an interrupted publication. A forced exit can outrun the file. Exit 81 or 82 alone never authorizes a replacement.

A clean writer exit is 0. An unrelated failure can still exit 1. Check the writer's own `firstFault` separately for 81–83. The host’s `stopRequested` records an actual TERM or INT received by the supervisor. Failure cleanup alone never sets it. A stop request always rules out automatic replacement, even when the writer also recorded a fault.

### Check socket volume warnings

The supervisor starts checking attachments when the writer and proxy sockets pass their startup checks. It checks again five seconds after each scan while serving. Only Pools should hold `managed-socket`. Only Pools and the proxy should hold `inbound` and `outbound`. Even a stopped container with a read-only mount can prevent automatic replacement.

Alarm on `Unexpected socket volume holder`, `Socket volume inspection unavailable` or `Socket volume monitor unavailable` on supervisor stderr. Warnings do not stop a healthy writer or spend a launch. Repeated identical observations are quiet. Short attachments between samples can be missed. The monitor uses at most three filtered Docker listings per scan with a one-second timeout each, outside the serving checks. Docker may scan the whole host for each filter. At most eight container IDs reach the monitor and none are printed.

For a blocked cleanup, check the failure at stage `cleanup` immediately before `cleanup_failed`. The previous checker reads the same history using the cause in the first column. The current checker also reports `volumeCause` and an explanation.

| Stored cause at cleanup | volumeCause | Action |
| --- | --- | --- |
| `host_not_empty` | `volume_attached` | Inspect running and stopped holders of the three socket volumes. |
| `command_failed` | `volume_removal_failed` | Removal failed and a fresh listing found no holder. Check Docker and verify remaining volumes. |
| `host_state_unverified` | `volume_inspection_unavailable` | Restore Docker access and check attachments and volume ownership. |

Use the recorded project on the private host. For each suffix above, run `docker ps -a --no-trunc --filter "volume=${PROJECT}_${suffix}"`. Verify ownership before stopping or removing anything. Never force volume removal. Keep admission closed, preserve the task files and [reconcile the host](#5-reconcile-a-blocked-host) before starting again.

### Monitor the task and stop it

Give an independent alarm service its own trusted Compose base with two readers named `pools-observer` and `watch-observer`. Use pinned images with their own alarm configuration, no other task mounts and no access to the engine. Use this task's project name as `PROJECT`. The generated observer overlay mounts only each reader's health directory read-only at `/health`, using the producer's UID in a separate container. Keep readers running independently of the supervisor. The packaged [outside reader](outside-reader.md) covers the host record and these health files with one process and one webhook. Use your own readers for anything it does not report.

```sh
docker compose -p "$PROJECT-observers" -f "$READERS" -f "$TASK/observers.json" up -d --no-build --pull never
```

Pools writes `POOL_AUDIT_HEALTH` at `/run/pool/state/audit.json`. Its reader sees `/health/audit.json` beside the usage reading. Alarm on a missing, malformed, future or unhealthy audit reading, or a `checkedAt` older than 90 seconds.

Watch writes `POOL_WATCH_HEALTH` at `/run/pool/state/watch.json` on a separate mount. After the initial task or an automatic replacement becomes ready, the first reading at `/health/watch.json` can take up to a minute because Watch checks at second 15. The freshness limit allows for this delay. Alarm after 120 seconds without a fresh Watch reading. Count from the last valid `checkedAt`, or from the start of monitoring if there has been no reading. A missing file never resets that clock. Alarm immediately on malformed or future readings, `healthy: false` or `deliveryFailed: true`. The supervisor does not interpret these files. A healthy sample does not prove receipt.

Watch's optional `planningWarning` is advice for administrators. It can lag by one tick and never resets the 120-second clock. Never page or restart a task on this field alone. For a slow plan, run [Watch's timing check](../../../workers/watch/README.md#sizing-watch-on-linux) on this machine, then give Watch more CPU or reduce the number of accounts. For a history warning, reduce accounts or quota windows.

On rollback, the previous release's observer and the example supervisor ignore the extra field and still check the original flags and timestamp. An older Watch omits the field. Its absence gives no assurance about planning speed.

Poll the [private writer snapshot](README.md#read-the-writer-with-service-logs-off) every five seconds. Its 30-second freshness limit is independent of the last completed inventory read. A recent snapshot alone cannot confirm readiness.

Read `teamAvailability` beside `inventoryEvidence` in the same private writer report. **No usable team account observed** means the last scheduled inventory and route state yielded no candidate for a minimum team reservation. Check sign-in or renewal for `no_reading`, enabled subscription models for `no_route`, active holds or cooldowns for `blocked`, and the provider windows for `limits`. A last-resort Claude route is also `blocked` when database pauses are disabled because dispatch requires continuous confirmation. **Team account observed** (`candidate`) means at least one ordinary or last-resort route was available at that check. A particular caller, model or larger request can still be refused. Leave the writer running to accept sign-in and renewal. The verdict never gates readiness or restart.

Check `ageMs` on **Unknown**. Wait for a new sample after a missed or failed probe, a database pause, stale evidence or an unverified report. A connected slot with no reading stays unknown. A disconnected blank also stays unknown once the shared read takes five seconds, when a vault read can time out. A route must qualify on both the writer and database clocks, and time spent reading the database counts against the verdict's lifetime. A separate verified candidate still counts. Restricted-only candidates need an entitlement check.

A private companion file, `operator.json.availability`, must match the writer's run, launch, generation, publication and observation. Keep both files together. Older readers ignore the companion. Older writers give no verdict. Allow one short separate database connection and one observer thread after an inventory. The writer requests termination after 900 ms and accepts no result after one second. No further observation starts until the thread exits. The check makes no extra provider call. To bound work on the writer, more than 512 routes, 4,096 windows and aliases combined or 262,144 characters of route text give **Unknown**. These limits apply only to the report.

Read `secretStore` in the same private report. `state` is what the writer last learned of the store behind its records, and `since` is when that changed.

| State | Meaning | What to do |
| --- | --- | --- |
| `ok` | The store answers. | Nothing. |
| `limited` | Its request limit is reached. Accounts already read keep serving until their credential expires, and for 25 hours after their last read at most. No renewal or sign-in starts. | Don't restart the writer: a new one must read every record and isn't ready until the store answers. Find what else uses the limit. A 1Password hourly limit ends within 60 minutes, a daily one within 24 hours. |
| `read_only` | It answers reads and refused the last write. Accounts keep serving until their credential expires. With none left the pool waits for the store. | A live answer is ended for a renewal at most once, if the store has not been seen to refuse a write for 15 minutes. Check its limit for writes and the token's right to create items. |
| `unreachable` | It doesn't answer. Accounts keep serving for 60 minutes after their last read. | Restore the store or its worker. |
| `not_understood` | It answered in a way that this release does not understand, most likely a refusal. Accounts keep serving for 10 to 15 minutes, and longer while reads work. | Check the store's token and its access to the vault, then whether a proxy or a portal answers in its place, then ask whoever looks after this release. |
| `not_understood_limited` | The pool closed for an answer that this release does not understand, and the store is over its request limit since. | Until the limit ends nobody can tell whether the pool still has access: up to an hour with 1Password, or up to 24 hours for its daily limit. The pool asks again by itself then. |
| `refused` | It refuses the pool's access. | Check the store's token and its access to the vault. |
| `unknown` | The writer is older, has not asked yet, or `operator.json.secret-store` does not match this report. | Read again. |

The pool is not ready while it is `refused`, once it has been `not_understood` for that long and no read works, and once accounts were last read more than 60 minutes ago while it is `unreachable`, or more than 25 hours ago while it is `limited`. It stops being ready sooner if the access of every account has ended and the store takes no renewal: while it is `limited`, `unreachable`, `not_understood` or, in a pool without a metered account, `read_only`. Then it [waits for the store](#wait-for-something-outside-the-pool), as long as the store’s own worker says so. With `read_only` it waits until the store takes a write, and the renewals are tried again within a quarter of an hour, or within 40 minutes if only the renewed sign-in still has to be stored. That wait also ends if none was refused for 45 minutes or if the store’s worker says nothing. A new writer is ready for its first ten minutes even if every access has ended, because a start needs that. Then it waits too. [Requests to the secret store](../../../workers/gateway/TEAM.md#requests-to-the-secret-store) has the numbers.

Read `missedInventory` in the same private report. It names why the last scheduled inventory that was skipped or unavailable gave nothing, and `at` is when. It stays until the next one or until the writer is replaced, so compare `at` with `inventoryEvidence`. `null` means that this writer has missed none, is older, or that `operator.json.missed` does not match this report. The proxy's own reader reads the accounts about 15 seconds later, so one missed minute leaves the readings current as long as the proxy and the route work.

| Reason | Meaning |
| --- | --- |
| `late` | The writer woke more than five seconds after second 35. |
| `still_reading` | The inventory before was still running. |
| `busy` | The writer had no place left for another task. |
| `ledger` | Usage records could not be written at that moment. |
| `route` | The office route had no valid proof. See `outside`. |
| `lease` | The writer could not confirm its lease in the database. |
| `slow_check` | The readiness check took longer than five seconds. |
| `proxy_failed` | The proxy did not answer, or with a list that does not match the accounts. |
| `proxy_slow` | The read, with the lease check before it, took longer than 21 seconds. |
| `unknown` | None of these. |

With `busy`, `ledger`, `route`, `lease` or `slow_check` the pool refused requests at that moment too.

Read `outside` in the same private report. It names what the last readiness check found away outside the pool, or what is wrong with its [usage records](#wait-for-the-usage-records), and since when. `unknown` also means that nothing is.

| State | Meaning | What to do |
| --- | --- | --- |
| `office_route` | The Tailscale worker says that the route is down. | Check the exit node and the line at the office, then whether the route’s own node is still signed in to Tailscale. |
| `address_check` | The route is up, but for 15 seconds the page at `check_url` gave no address through it, or none directly. Right after a start or a return of the line, one such answer is enough, and a page that takes longer than a second counts too. A line that has just gone often looks like this first. | Check the line, then this host’s own connection, then that page. A page that answers with an error, has moved, has no address in the route’s IP family or is not set looks the same and needs a person. |
| `secret_store` | The store turns the pool down, or is away and the accounts were last read more than 60 minutes ago, or is over its request limit and they were last read more than 25 hours ago. While it is away or over its limit it also shows earlier if the last account that could serve is out for another reason and a record can’t be read, or once the access of every account has ended. Its own worker says so, or said so within the last eleven minutes and no read was answered since, and nothing else failed. For ended accesses it is enough that the store refused the last write. | See `secretStore` above. |
| `checking` | The Tailscale worker says that the route is up and has not finished fetching that page. A line that swallows everything takes it 15 seconds. | Read again. |

The pool [waits for the first three](#wait-for-something-outside-the-pool) instead of stopping. A wrong address, the host’s own address, a daemon that has ended or a worker of the route or the store that does not answer is never named here.

Read `renewals` in the same private report. It lists each account whose due sign-in could not be renewed, the one with the least time first. All but the last two kinds below serve until then. `position` is its place in the accounts file, counted from 1, `until` is when its access ends in Unix milliseconds. After that it is out until a try works. An empty list means that no account is known to be late or out. That holds after a restart too: one that was lost is listed from the first inventory on, one that is only late once its next try has failed. An account signed out on purpose isn't listed. `null` means that nobody can say: the writer or proxy is older, or the last inventory or the look into the account journal failed. The pool keeps trying by itself. It shows here at the inventory after the failed try, so within about two minutes.

| `reason` | What to check |
| --- | --- |
| `route_closed` | The provider's sign-in address can't be reached. Check the office route, then the provider. |
| `provider_busy` | The provider answers with an error or a limit. Wait. |
| `provider_blocks` | The provider answers with something else, such as a protection page. If only one account shows it for hours, sign it out and in again. |
| `client_refused` | The provider refuses this program, not the account. Expect it on every account of the provider, and check for a newer release. |
| `account_busy` | Requests on the account did not end in time for the change. |
| `secret_store` | The secret store takes no writes. See `secretStore`. Once no account is left whose access goes on, the pool waits for the store. |
| `waits_for_others` | Other accounts of the provider failed, so they take turns. |
| `unconfirmed` | It is out, since `until`. The store may have its sign-in or may still take it, or the pool restarted and no longer knows why it is out. `pools admin status` says whether to wait or to sign it out. |
| `lost` | It is out, and `until` is when that happened. [Sign it out, then in again](../../../workers/gateway/TEAM.md#reconciling-a-held-slot). |

A lost account stays in this list until it is signed out or in again. After a restart its reason is `unconfirmed`, and `until` is when the renewal began that lost it. After three and a half minutes its status says `uncertain`, and Watch reports it if [its delivery is set up](../../../workers/watch/README.md#operations-channel). The [outside reader](outside-reader.md) sends one message when an account that still serves has 15 minutes left. While that message is open, another account in the same trouble adds none: look at the list.

Read `leftOut` in the same private report. `accounts` lists each account that is read and left out on purpose, because use beyond its plan would be paid. `position` is its place in the accounts file, counted from 1, and `reason` is `extra_usage_enabled` or `credits_available`, with what to do under `codes` below, or `extra_usage_unclear`. That one means that Claude's usage page says extra usage is off, while its answers to requests say it can be spent. Nobody can tell which is right, so the account stays out. Look at the extra usage setting of the account and of its organization. Switch it on, wait until the reason is `extra_usage_enabled`, and switch it off again. Or sign the account out and in again: it is then tried once more. If the account is also in `usagePages`, only the page can say that extra usage is off again, so it stays out until the page gives a complete answer, whatever the setting says now. `read` lists the accounts with a usable reading and whether one has something left (`left`). `unserved` names the providers that nobody can use: such an account is out, and no other one is read. `withoutWeek` lists the places of Claude accounts whose plan shows no weekly limit for all models, only for single ones. They serve, and forecast and dial keep them apart. If one of them had such a limit before, look at the provider’s usage page. `order` changes when the accounts file does. It is a short digest of the account labels, so somebody who knows how they are named could guess them. `null` means that nobody can say, as with `renewals`.

Such an account can stay out for weeks, so it is told once and is no fault. Watch stays healthy, keeps judging the other accounts and sends one message if [its delivery is set up](../../../workers/watch/README.md#operations-channel). The [outside reader](outside-reader.md) sends one too. Neither repeats it after a restart. If no account of the provider serves any more, both say that as well. An account stays in this list while its usage page gives no answer, since what was said last still holds. It serves nobody, and Watch stays healthy, so Watch does not tell you that the page is silent. You hear it here:

- A ChatGPT account has `since` in `answers`, below, after five minutes. A Claude account is in `usagePages`, below, after 40 minutes without a complete answer.
- After six hours the [outside reader](outside-reader.md) says that a usage page is silent. If it has already said that of another account and not every page is back, it adds nothing: look at the two lists.
- Once the page gives a complete answer that says that nothing beyond the plan can be spent, the account serves again. Watch and the outside reader each say so. ChatGPT's page is asked about once a minute until then, less often after a 429 or if it names a time to wait. If an answer to a request had named ChatGPT's credits, the page may not be believed until half an hour after that answer. If page and answers have contradicted each other (`extra_usage_unclear`, or the same with ChatGPT's credits), the page has to say yes and then no, or the account needs a new sign-in.

In three cases an account whose page is silent is not in this list. It serves nobody then either, but Watch calls the readings of the provider stale, as for any other account:

- After a restart of the pool or a new sign-in, which forget what was said. The account is in `answers` or `usagePages` with `answered: false`, and the outside reader sends no message about its page after six hours.
- If ChatGPT's page refuses the sign-in with a 401 or 403. The account is in `accountsOut` then.
- If a ChatGPT account is out only because of a monthly spending limit, in an answer that says nothing about credits.

Read `usagePages` in the same private report. It lists each Claude account whose usage page was asked and gives no complete answer, the longest silence first. ChatGPT's pages are in `answers`, below. Claude limits how often that page may be asked, all programs of an account together, so a list is nothing unusual and no fault. With `answered: true` the account serves on by what Claude's answers to requests say, unless it is in `leftOut`, and `since` is the page's last complete answer. With `answered: false` no complete answer has come since the sign-in or since the pool started, `since` is the first question, and the account does not serve until one comes. Signing in again does not help either: each time it costs one more question. With `counted: true` Claude's answers to requests have not named a limit they use for an hour, so the pool counts 1% for each. A busy account then closes after about 100 answers and stays closed until the page answers, although it may have room left. Nothing can be done here but wait, and tell whoever looks after the release. If `codes` also shows `claude_invalid_usage` now and then, the page does answer, but this release cannot use what it says. Claude may have changed it: report that, since only a new release helps. The accounts serve on until then, out for about one minute in ten. The pool asks again by itself, at most two hours after a refusal. Asking more often makes it worse, and so do other programs that show the usage of the same account: end those. While the page is silent, nobody here sees that the owner uses the account outside the pool, that its plan changed, or that extra usage was switched on while the pool does not use the account. The [outside reader](outside-reader.md) says it once after six hours. `null` means that nobody can say, as with `renewals`.

Read `answers` in the same private report. It has one `word` for each ChatGPT account, by its `position` in the accounts file. The word says whether what ChatGPT adds to its normal answers can stand in for the account's usage page:

| `word` | Meaning |
| --- | --- |
| `learning` | The account's answers have not agreed with its page for long enough yet. That takes at least 20 answers over at least an hour, so an account that nobody uses stays here. So does one whose page says nothing about credits or shows a spending limit. A new sign-in and a restart begin it anew. |
| `proven` | They have. The account can serve without its page for a day. |
| `closed` | They have, but while the page was silent something closed the account until the page answers: a 401 or 402, a refusal about money or the plan, or three requests in a row that ended before an answer began. |
| `differs` | An answer lacked something or did not fit the page. The account serves with its page as ever, and has to prove itself anew. If this stays for days, tell whoever looks after the release. |
| `workspace` | The plan is not a personal one (Plus, Pro or Pro Lite), or has no name that this release knows. Members of a workspace can spend its credits, and nobody has shown that their answers say so. The account serves only with its page. |

None of these is a fault, and nothing has to be done about them. Never buy credits or send a request to change a word.

`since` and `answered` are there only while the account's usage page has brought no complete answer for five minutes. OpenAI has published no limit for that page. With `answered: true`, `since` is its last complete answer, and a `proven` account serves on for a day after it. Any other account is out until the page answers. An account that serves this way stops when 5% of a limit is left, because ChatGPT goes on with credits by itself once a limit is empty. It then still shows its balance, and is back after the end of that limit. It also stops at the first answer that says credits can be spent, or that lacks anything. With `answered: false` no complete answer has come since the sign-in or since the pool started, `since` is the first question, and the account serves nobody until one comes.

Read `ownRefusals` in the same private report if members are refused with `rate_limited`. It lists the keys whose owner asked for too much at once in the last hour, the most refused first: `credential` is the UUID that `pools admin keys` shows and `pools admin revoke <uuid>` ends, `count` how many requests were refused, `since` when that began and `at` the last one. A person with several keys can stand here several times. Such a refusal costs the others nothing, so there is no hurry: talk to the person first, since it is mostly a program that sends hundreds of requests at once. This list names people. It is only in this report, never in a log, a message or on the page. It holds the 64 keys refused last, and a restart of the writer empties it. `null` means that nobody can say.

Read `accountsOut` in the same private report. It lists each account that has no working sign-in, and each one that is out, or out for some of its models, until an empty limit resets. Those with a known end come first, the soonest at the top. An empty list means that every account has a sign-in, that no provider refused one at the last look, and that no account waits for such a limit. Look elsewhere then. An account left out because of paid use is only in `leftOut`. `codes` warns about answers the pool cannot use. An account at a limit that the provider still names shows it in its balance. If the provider gives no usable answer, for example an error or a request to wait, the account is in no list either, unless it is in `leftOut`, even if its sign-in was refused before that. For Claude the last word on the sign-in stays. `checked` under `usageShape` lacks the provider then. `null` means that nobody can say: the proxy or the writer is older, the last inventory is not usable, the look into the account journal failed, or the list was too long to send. Every inventory says it anew, so a reason is gone about a minute after it ended.

Each account has one reason. If two apply, the one further up in this table counts.

| `reason` | Meaning | What to do |
| --- | --- | --- |
| `lost` | The provider ended the sign-in at its renewal, or its answer got lost. `renewals` says since when. | [Sign it out, then in again](../../../workers/gateway/TEAM.md#reconciling-a-held-slot). |
| `unconfirmed` | A renewal was not finished. The store may have the sign-in or may still take it, or the pool restarted meanwhile. | Run `pools admin status` for the account first. It says whether to wait or to sign it out and in again. |
| `no_sign_in` | Nobody has signed in for this slot. | Sign in. |
| `signed_out` | An administrator signed the account out. Nothing else reports it. | Nothing, if that is on purpose. Otherwise sign in. |
| `refused` | The provider answers the usage read with 401: it does not accept the sign-in. | If the account is also in `renewals`, start with the reason there. Otherwise sign in again with the same account. For another account sign it out first. |
| `denied` | The provider answers the usage read with 403. | If all accounts of the provider show it, check the office route and whether the provider blocks it. For a single account check its plan and its organization at the provider, then sign in again. |
| `unreadable` | The proxy cannot open the account’s record, for example because it was sealed with another vault key. | Check that the pool runs with the vault key it had. Without that key [sign the account out, then in again](../../../workers/gateway/TEAM.md#reconciling-a-held-slot). |
| `expired` | The pool has the sign-in, but its access has ended, or ends within a minute, and no renewal has worked yet. | Read the reason in `renewals`. The pool keeps trying, and the account comes back by itself. |
| `not_read` | The last look brought no record of the account that the pool may use. It takes no requests until one does. | Look again after a few minutes, since a single slow look can cause it. If it stays, follow the steps below the table. |
| `empty_limit` | The provider reported a five-hour limit or a week as empty and then stopped naming it. The pool still counts it as empty. | Wait until `until`. Nothing is wrong with the account, and a new sign-in brings no quota. |
| `other` | The proxy or the writer is newer than this reader and gives a reason it does not know. | Read the report with the tools of the release that runs. |

If an account stays `not_read`:

1. Check `secretStore` and `outside`. If the store or the route is away, all accounts come back with it. If both are fine, treat each account as a single one.
2. Run `pools admin status` for the account. On `disconnecting` repeat the sign-out. On `uncertain` sign it out, then in again. On `pending` wait. On `admin_disconnected` it was signed out on purpose, and only its empty record could not be read.
3. On `disconnected` look at the item `pool.<slot>` in the store. If it was deleted, do not restart the pool, since no new writer becomes ready then: [write an empty one and sign in again](../../../workers/gateway/TEAM.md#requests-to-the-secret-store). If its value begins with `pool-v`, but not with `pool-v1.empty.`, a later release wrote it. This release cannot read or clear it, and a sign-out would stay unfinished: run that release again. If the item is there and looks like that of the other accounts, check that only `pools` may read it.

A service slot has no sign-in, and neither `pools admin status` nor a sign-out takes one. `no_sign_in` means that it is not activated, and `not_read` that its key is missing or that its key or configuration changed. See [Rotation and recovery](../../cliproxy/GEMINI.md#rotation-and-recovery).

`position` is the account’s place in the accounts file, counted from 1. Only `empty_limit` has the other fields. `until` is when it ends by itself, in Unix milliseconds, and the next reading after that can bring the account back. If its models return at different times, it is the first of them. It is the reset the provider gave. With `estimated: true` the provider gave none that the pool could use, and `until` is the end of a full period since the limit was seen empty, so the real reset can be earlier. With `partly: true` only some of the account’s models are out for this reason, for example one family whose week is empty. It can end before `until`, once readings show the limit with room again.

Read `usageShape` in the same private report. `checked` lists each provider whose inventory included a parsed usage response for every active subscription with an account. Empty or retired slots do not count. Require the provider in `checked` and no relevant warning in `codes` before relying on a clean check. Missing evidence, an older proxy or an unmatched `operator.json.usage-shape` file leaves the check unconfirmed. `counts` says how often each code has come up since the writer started, and never goes down. A code that stays counts once. It counts again only if it returns after a complete check without it. A writer restart resets the counts. The Gateway adds the `invalid_usage` code, and takes the provider out of `checked`, when the scheduled read brings a reading that the proxy accepted and the Gateway cannot use. These signals never control readiness or admission.

| Code | What to check |
| --- | --- |
| `claude_extra_usage_enabled` | Turn off Extra usage and wait for a new reading. |
| `claude_unknown_field` | Check support for a new field or limit kind. |
| `claude_unknown_exhausted` | Verify which models the exhausted limit covers. |
| `claude_conflicting_windows` | Compare duplicate counters for differences over one percentage point or one minute. |
| `claude_invalid_usage` | Check required windows, scoped limits and the extra usage setting. An account without a five-hour limit can stay closed for up to five hours after one such answer. See [the first check](../../cliproxy/README.md#check-the-first-real-answer). |
| `claude_no_limits` | The answer shows no limit at all. That is a seat billed by use, which the pool never uses, the free organization of the same person, or an account nobody used. The account is asked again every minute and serves after the next usable answer. |
| `claude_week_unclear` | The answer gives no weekly limit for all models, and does not prove that the plan has none. Leave the account out, and report what the provider’s usage page shows. |
| `codex_invalid_usage` | Check that both windows are valid, or that one is null and the other is a week. The same hold and [first check](../../cliproxy/README.md#check-the-first-real-answer) apply. |
| `codex_credits_available` | The account can spend credits, and Codex does so by itself once the plan is used up. Such an account is not used. OpenAI has no switch for it on Plus and Pro: use the credits up elsewhere and turn automatic reload off. In a workspace, ask its owner. After the next reading without credits the account serves again, without a new sign-in. A plan that shows no five-hour limit any more can take up to five hours. |
| `codex_credits_unclear` | The answer describes credits in a form this release does not know. Leave the account out until a new proxy release accepts it. |
| `codex_additional_limit` | Verify the scope of an additional rate limit. |
| `codex_additional_blocked` | Check the extra limit for exhaustion, refusal or missing data. |
| `invalid_header` | Check that the proxy and writer agree on the usage header format. |

While an account is out because of `codex_credits_unclear`, nobody can say what it may spend. Watch then calls all quota readings of that provider stale, asks to check the provider connection and reports itself unhealthy, although the other accounts serve. Look at `codes` first, and take the account out of the pool.

With sampling on, Watch can open a critical capacity incident for a flat zero subscription balance even without an hour of demand. Health confirms Exhausted over two quarter ends. The healthy account count there measures connection evidence, so it can stay positive at the limit.

In `pools-observer` also check `/health/usage.json`. Alarm on `expiredPending=true` or a missing, malformed, future or older-than-90-second reading. Investigate expired deliveries across replacements. Never replay them.

A private Watch warning **No usage quarters sealed since …** means six complete quarters have gone unsealed under this writer. Usage reports are incomplete for requests since the UTC time shown. Check the writer snapshot above for lease faults and the usage file for expired deliveries. Confirm sampling mode publication, then check whether new quarters appear in Ledger. Even an idle writer seals quarters. Do not restart solely on this warning. [Watch clears it automatically](../../../workers/watch/README.md) once sealing resumes. Earlier gaps may remain.

For a planned replacement, send TERM to the foreground supervisor once and let it end. Leave the members' address open until then: closing it first can cut the [running answers](#running-answers) that the stop lets finish. Once the supervisor has ended, whatever its exit code, close the address at once and keep it closed until the checks after the next start have passed. Nothing holds Gateway's port on the host any more, so another program there could take it and collect members' keys. If the supervisor does not end, close the address too.

On TERM the supervisor removes its readiness file and stops Watch first, allowing ten seconds to finish receiver calls. Pools then gets the configured drain plus six seconds, with Access, Ledger, engine dependencies, proxy and a supervised Gateway still running. Gateway ends right after Pools, see [Running answers](#running-answers). Pools owns stopping producers, the final usage pass and lease release. The supervisor reserves four seconds total for Ledger and Access and eight for the frozen engine project inside a 119-second deadline. The default `--drain-ms 90000` gives Pools 96 seconds. Values outside 1 through 90000 are refused. Inside the Pools container the worker gets the configured interval plus 5.5 seconds for lease release and scheduling. The host keeps one second for control overhead. A late stop shortens remaining deadlines. The proxy has its own subsequent 119-second stop window. Allow both windows and project cleanup in the outer service manager. For systemd set `TimeoutStopSec=360` and `KillMode=mixed`. Its usual 90 seconds would kill the supervisor in the middle of a stop, and the containers would go on without it. Its usual kill mode also signals the Docker commands the supervisor is waiting for. Stop the pool before you reboot the host, since Docker and the host allow far less.

#### Running answers

A stop takes only as long as the longest running answer. With nothing running, or only WebSockets without an answer, it is a matter of seconds.

- **New model requests** get HTTP 503 with `Retry-After: 5` as soon as Pools is told to stop, normally about a second after the stop begins. While Watch still drains or has died that takes up to 10 seconds, and up to 20 if it hangs. Until then they are served. A new turn on an open WebSocket gets an `unavailable` error event. Sign-ins and administrator requests get a plain 503. Once Gateway has ended, connections are refused until the next start.
- **Running answers** finish, through a supervised Gateway too. A caller who reads so slowly that much of the answer is still on its way when Pools ends can lose the rest. With the default drain an answer that still runs 85 seconds after Pools was told to stop is cut.
- **When a part dies:** with Watch or Ledger running answers finish in the same way. With Access they last until their next key check, at most about 40 seconds, because nobody can say any more whether the key is still valid. An answer on a WebSocket needs that check to end, too. With the proxy, the engine or Pools they are cut at once.

The release that runs does the stopping. An upgrade from a release without this section still cuts answers after 3.5 seconds.

#### End a stop in a hurry

Send the supervisor its one TERM first. Then end Gateway yourself, as root in a Bash session of its own. It cuts what still runs after 3.5 seconds, Pools books those requests as interrupted and ends cleanly:

```sh
set -euo pipefail
PROJECT=$(python3 -IBSc 'import json; print(json.load(open("/var/lib/managed-pool/control.json"))["project"])')
docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.service=gateway" | xargs -r docker stop -t 5
```

This does not shorten a hanging Watch, a sign-in renewal or a Pools that does not answer. Never do it while the pool serves: Gateway would be gone, and nothing starts it again. A second TERM to the supervisor changes nothing. `--drain-ms` at the start sets a shorter limit for every stop. Below 5000 a cut answer costs the final usage pass and the early lease release.

A stalled database can leave the writer waiting for a transaction reply even after its work was cancelled. The managed Pools process has one independent timer. The earliest deadline wins. The Pools socket wrapper preserves exit codes 81 through 83 unless it receives a stop as described below. The packaged deployment disables service logs. Capture the foreground supervisor's stderr for alerts. On inspecting the stopped container, the supervisor prints the matching line below. It exits 1 if the task fails and cannot be replaced. Before cleanup removes the container, you can also read the code with `docker inspect --format '{{.State.ExitCode}}' "$POOLS_CONTAINER"` using the Pools container ID. If Docker cannot confirm the exit, treat the stop as unverified.

| Foreground supervisor stderr | Meaning |
| --- | --- |
| `Pools watchdog exit 81 writer_fault` | A permanent writer fault ended the process. Cleanup finished or the five-second fault timer expired. |
| `Pools watchdog exit 82 freshness_expired` | 25 seconds from the start of the last confirmed lease acquisition or renewal. Only a confirmed renewal advances this deadline. |
| `Pools watchdog exit 83 shutdown_timeout` | Four seconds beyond the configured drain from the first TERM or INT, 94 seconds by default. Renewal continues through a planned drain. |

Exit 81 identifies a writer fault even when cleanup completed before the timer fired. The writer records `stopRequested` independently. The wrapper records a separate [task stop marker](README.md#read-the-writer-with-service-logs-off) for TERM or INT, including a supervisor stop during failure cleanup. With a verified marker write, a clean child exit stays 0, exits 81 and 82 become 84, and exits 83 and 130 keep their meaning. A failed marker write forces exit 84 even after a clean child exit. The wrapper still forwards the stop. A signal sent directly to the writer bypasses the wrapper. Do not restart automatically after a requested stop. A clean stop without a fault exits 0.

#### Stop result

After reaping the writer on a requested stop, the wrapper tries to save `$TASK/pools-health/stop-result.json`. Match `runSequence` and `launchOrdinal` to the stopped launch. This diagnostic never authorizes a restart. On exit 84 check both fields.

- If `markerRecorded` is false, verify the private handoff file, health directory ownership, permissions and free space. A visible marker can still have failed to sync. The wrapper forwarded the stop even if the child exited 0.
- If `childExit` is 81, check `firstFault` in the writer snapshot for the same generation. For `lease_lost`, check for a competing owner or an expired lease. For `writer_defect` during shutdown, check for a failed lease release or a missing commit reply. Check PostgreSQL and wait for any surviving lease to expire. Never clear it manually.
- If `childExit` is 82, check database availability and the last confirmed renewal. The freshness timer can fire without publishing a fault.

A missing or mismatched result, a null child status or a missing final snapshot leaves that evidence unknown. Confirm writer death and reconcile outstanding work before starting manually. Never replay requests.

Writer process exit 130 means a second TERM or INT forced the writer to stop mid-drain, even after a fault, so check for requests in flight before starting it again. The final snapshot may be missing. Exit 130 always requires manual reconciliation.

Exits 82 and 83 take precedence if the freshness or shutdown deadline ends the process first. To see why the writer faulted, check `firstFault` in the [private writer snapshot](README.md#read-the-writer-with-service-logs-off). For example, an admission can reach its 15-second deadline and record `admission_deadline`, then the five-second fault timer can end the process with exit 81. A forced exit can interrupt publication. If the cause is missing, treat it as unknown.

The timer exits without querying PostgreSQL or clearing the lease. A process that cannot run its timers still depends on the outer stop limits. A transaction sent before exit can commit even if its reply never arrives. Treat a lost commit reply as an unknown outcome. Check the current state and private audit log before acting. Do not repeat a sign-in or credential exchange. Only a verified serving fault can lead to [automatic replacement](#automatic-replacement-after-a-serving-fault).

Expect exit zero. A forced stop is a failure. [A Watch that died](#when-watch-dies) still leaves the writer its time. If nobody can confirm that Watch has ended, the supervisor kills Pools so the lease expires naturally. If writer exit cannot be verified, it skips automatic project teardown. Keep the task isolated, stop Watch and confirm writer death before removing any dependencies. On failure keep traffic closed, check the reported project with `docker ps -a --filter "label=com.docker.compose.project=$PROJECT"`, and verify the old writer and receivers have stopped. Reconcile outstanding work before replacing a forced task. Never clear a lease manually or replay a request. Stop the old observers with the same Compose files and `down` after confirming the task's final state. Retire the private task directory and any remaining task-local socket volumes. Keep persistent vault and Events data. Use a fresh task path for every attempt, including rollback. Wait for expiry if the old lease survived. Check the new generation is higher before restoring admission.

#### When Watch dies

When Watch crashes, is killed or runs out of memory, the supervisor closes admission and stops the task. [Running answers](#running-answers) and sign-in renewals still get their time:

1. Docker has to confirm that the original Watch container has exited, whatever its exit code.
2. The supervisor waits seven seconds. A notification that Watch had already handed over can still be on its way, for the four seconds that Slack’s worker has, and the writer keeps its lease until then. Answers and renewals continue meanwhile.
3. Pools gets the same drain as in a planned stop, saves its renewals, releases the lease and exits 0.

A Watch that ignores TERM is killed after its ten seconds and then counts as dead too. The seven seconds then come out of the writer’s allowance, so with the default drain it has at most 90 seconds instead of 96. An answer is still cut after 85 seconds, but the final usage pass and the lease release may then run out of time. In that case the lease expires by itself. The task still stops within 119 seconds before the proxy’s own window.

If Docker cannot confirm the exit, Watch may still be sending. The supervisor then kills Pools at once. That cuts off running answers, and an account in the middle of a renewal can need a new sign-in.

The same happens if the engine is dead too: the writer shares its network and could neither answer nor save a renewal. If the writer is already dead, nothing waits for it.

In every case the task exits 1 and is not replaced automatically. Find out why Watch ended, then [reconcile the host](#5-reconcile-a-blocked-host). A notification whose receipt was not saved is sent again by the next Watch, so it can arrive twice.

### Automatic replacement after a serving fault

The supported ways to stop a managed pool are to stop the foreground supervisor or the task. Signalling the writer process directly bypasses the task wrapper’s stop recording and may be followed by an automatic restart.

Only a previously serving task with a verified writer fault can be replaced. The supervisor closes readiness, checks the original containers, drains the other services and confirms removal before starting another project. A stop request, competing owner, missing evidence, unverified shutdown, operator record failure or failed startup keeps the pool down. Never start a second supervisor while the first is checking the database.

Exit 81 requires a matching terminal writer snapshot. An unresolved admission, retry or settlement can trigger recovery. A renewal failure must be terminal for the configured pause mode. A reported lease loss needs proof that this writer’s own lease expired. A writer defect always blocks automatic recovery.

Exit 82 requires a prior healthy reading and a fresh snapshot for the same run, launch, generation and writer. The declared `freshnessDeadlineAt` must be within 1,000 ms of the original container’s `FinishedAt`. The final reading must be no later than the exit or the deadline plus 1,000 ms. A clock discrepancy above 1,000 ms, a conflicting fault or a missing deadline blocks recovery. Only after the database confirms the old lease expired can the host report `freshness_deadline_declared`. The writer’s own `firstFault` can remain unknown.

While admission is suspended, new inference requests can receive HTTP 503 with `Retry-After: 1`. When readiness checks time out and the same writer has a verified deadline within ten seconds, the supervisor can wait once for that deadline plus one second, up to ten seconds total within the existing writer stop budget. It keeps admission closed. A renewed lease permits a fresh readiness check on the same generation. The supervisor never extends this wait for a new deadline. If it has to send TERM, the task stays down. A timeout alone cannot authorize a replacement.

The supervisor waits at least 30 seconds from confirmed writer death and checks for the same expired owner and generation under a PostgreSQL row lock. It allows up to 15 minutes after teardown for a confirmed connection failure to clear, the lock to become available or the same lease to expire. Each probe has up to seven seconds. Retries wait 2, 4, 8, 16 and then 30 seconds at a time, within the same limit. These checks spend no launches.

The supervisor waits on `database_unavailable`, `lock_busy` or `lease_wait`. A competing owner ends recovery immediately. A missing lease or an inconclusive check, including a statement timeout or a connection lost during the query, stops recovery with `lease_inconsistent`. Verify the lease before starting again. The new writer must replace that exact lease, even if a different owner has come and gone since the check.

A PostgreSQL that is starting up, shutting down or recovering counts as a connection failure, in this check and while serving. So do a refused, reset or cut connection, a resolver without an answer (`EAI_AGAIN`) and a login or server without a free connection (SQLSTATE `53300`), which the launcher also names while serving. A refused login, a missing grant or database, a certificate that does not fit and a name that does not exist (`ENOTFOUND`) end the check before a replacement at once. While serving they get the ordinary 20 seconds, with admission closed. While serving, a server that takes no writes, such as a copy that took over, counts as away too, because no lease can be renewed in it. The writer itself ends on it with a `writer_defect`, so there is no automatic replacement and a person has to restore a database that takes writes. None of this extends the lease: the writer stops admitting at its first missed renewal and ends 25 seconds after the last confirmed one, before its 30-second lease does.

**Before planned database maintenance, stop the pool** if PostgreSQL may be away for more than 10 seconds. Restart PostgreSQL in `fast` mode. In `smart` mode it refuses every new connection until the last session has ended.

A replacement follows only when the writer ended by itself. If only new connections fail, the writer still renews its lease over the connection it has: in `smart` mode, without a free connection, or when name lookups fail. After the 20 seconds the supervisor then has to stop it, records `supervisor_stopped_writer` and waits for a person. The same can happen when the database returns after about 20 to 25 seconds, just before the writer’s own deadline.

Up to three replacements may start. Six uninterrupted hours of verified healthy service on one generation restore the budget. The cumulative recovery count stays visible. A replacement gets up to 180 seconds to become ready. If startup fails, the supervisor keeps the pool stopped for a person even when launches remain. Read the recorded failure and [reconcile the host](#5-reconcile-a-blocked-host). The existing shutdown allowances still apply.

Monitor the private host record independently of the foreground process. Alert on every increase in `recovered`, including when a later failure is already visible. A `restart_waiting` event means the supervisor still holds the lock. A `restart_starting` event spends one launch. Confirm `restart_recovered` and a higher ready generation before restoring traffic. Both `restart_blocked` and `restart_exhausted` require a person. A failed replacement reports its startup failure even when the launch count is below the limit. Treat missing or stale host observations as an alarm.

The [Linux ARM64 rehearsal](tests/release_linux/README.md) checks the host record. The [outside reader](outside-reader.md) reports recovery, blocked and exhausted runs to a webhook. Its rehearsal uses a receiver on the same machine. Test your own destination before relying on it.

**Going back to the release before this one:** its proxy asks Claude's usage page about once a minute for each account, and an account without an answer from the last minute serves nobody. By all public reports the page refuses after about half an hour of that, for hours. Nothing stored stands in the way, but expect Claude accounts to stop serving. Codex is not affected.

The default `--build` rehearsal covers install, upgrade and rollback without automatic replacement. Allow 20 minutes (measured 12 minutes 52 seconds). Use `--build-with-restarts` to exercise automatic replacement as well. Allow 45 minutes (measured 17 minutes 59 seconds).

Keep the original task directory and its two health mounts in place for the run. Each replacement uses a fresh sibling named `$TASK.restart-N`, where `TASK` is the original path and `N` is the launch ordinal. After verified teardown the supervisor removes private input copies, keys and the active inventory copy. It keeps the current and immediately previous siblings for diagnosis, removing older stripped directories on successful startup. A cleanup warning for a leftover stripped directory allows recovery to continue. Remove that directory after checking it. Never remove files from a task whose shutdown is unverified.

If staging runs out of space, the supervisor removes its partial sibling, reports `task_storage_full` and stops without charging a launch. Check the foreground warning if the host record could not be written. Check for a cleanup failure, free space and reconcile before explicitly starting with a fresh task path. A pre-existing directory is never adopted or removed.

Open streams can end mid-response. Treat partial output as incomplete. Check the outcome before starting a new request. Recovery cannot resume an interrupted stream and does not replay it.

## 5. Reconcile a blocked host

The supervisor records the project as active before preflight. It holds the lock through cleanup and checks Docker for remaining managed project containers, stopped ones included. Independent observer projects can stay up. A clean stop records `stopped`. Failure records `blocked`. A killed supervisor can leave `active` even when Docker shows nothing. A failed start can also block before any container exists.

1. Keep traffic closed. Read the project from the private control record. Verify that the supervisor has exited and no outstanding Docker or Compose operation can still create a container. Fence the old host and all persistent stores before attempting a replacement elsewhere.
2. Complete [the shutdown checks](#4-observe-and-stop) for every old managed project. Verify writer and receiver death, reconcile uncertain work, retire the old project and wait for any surviving lease to expire. Never replay a request or credential exchange. A preflight refusal before creation needs its failed prerequisite fixed.
3. Only after those checks, set `PROJECT` to the exact recorded project. From the release root run the following command. In a checkout run it from `examples/pool-runtime`.

```sh
python3 -IBS managed/host_control.py --acknowledge-stopped "$PROJECT"
```

Expect `Manual reconciliation acknowledged. No task was started.` This takes the same lock, checks the recorded project and refuses remaining managed containers. The operator owns the checks on outstanding operations, stores, deliveries and lease expiry. Start explicitly with a fresh task directory. If the control files are missing, damaged or untrusted, keep the host isolated and restore trusted control state after fencing and reconciliation. Never substitute an empty record. One case needs no restoring: if the very first start on a host was interrupted under this release before its record existed, the next start continues as the first. The installer recognizes that by itself.

### Restart by hand after a crash

A crash of the engine, the proxy or the supervisor is never repaired automatically. After an engine or proxy crash the supervisor stops the other services, records `blocked` and exits. After a crash of the supervisor itself the containers keep running without supervision and the record stays `active`. These steps cover all three. Run them as root in one Bash session from the release root and stop at the first failure.

1. Close external admission. Confirm that the old supervisor and its Docker commands are gone. The first command fails while a supervisor still holds the host. If the last one lists a Docker command, wait for it to end or close your own, then repeat. A killed supervisor leaves its `ready` file behind. It means nothing.

```sh
set -euo pipefail
flock --nonblock /var/lib/managed-pool/host.lock true
PROJECT=$(python3 -IBSc 'import json; print(json.load(open("/var/lib/managed-pool/control.json"))["project"])')
RUNNING=$(pgrep -a '^docker(-compose)?$' || test $? = 1)
if test -n "$RUNNING"; then echo "Still running: $RUNNING"; exit 1; fi
```

2. Stop what is left, in the supervisor's order, then remove the project's containers, socket volumes and network. The writer may need 96 seconds, since it lets [running answers](#running-answers) finish, and the proxy 119. After an engine or proxy crash usually nothing is left. The last wait lets a lease expire that a killed writer could not release.

```sh
set -euo pipefail
for SERVICE in watch pools gateway ledger access engine proxy
do
  docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$SERVICE" | xargs -r docker stop -t 120
done
docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | xargs -r docker rm
docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | xargs -r docker volume rm
docker network ls -q --filter "label=com.docker.compose.project=$PROJECT" | xargs -r docker network rm
sleep 30
```

3. Check that everything is down, then acknowledge the project. The list must be empty. If a volume could not be removed, find its holder as described under [socket volume warnings](#check-socket-volume-warnings). Never force it.

```sh
set -euo pipefail
LEFT=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")
test -z "$LEFT"
python3 -IBS managed/host_control.py --acknowledge-stopped "$PROJECT"
```

4. Start again with the same command and options as before, but **a fresh `TASK` path**. Expect a higher generation. Do not repeat a start that refuses its engine files, vault or lease. Keep admission closed and find the cause first.
5. Before restoring admission check for accounts held by an interrupted renewal with the held-slot query in the [team guide](../../../workers/gateway/TEAM.md#reconciling-a-held-slot). Requests that were in flight have an unknown outcome. Never replay them.
6. Delete the old task directory and its `.restart-N` siblings once the new task serves. After a killed supervisor they still hold private input copies.

After a reboot the containers are stopped and a tmpfs task directory is gone. If the control record says `stopped`, the supervisor finished in time and only step 4 is needed.

### Repeat a failed first start

Correct what the message names, reconcile as above and start with the same engine directory and a new `TASK` path. Never prepare or delete the trace settings by hand.

Two cases need a new engine directory or your word, and only for a pool that has never been ready. If an earlier release was tried on this host in between, the installer can no longer tell that no engine has run. Start with [`--new-engine`](release.md#execution-traces) if the engine directory was never used. If a power loss during the first engine start left `iii-observability.yaml` empty, there is no backup to restore. Prepare a new engine directory from your approved inputs and start it with `--new-engine`.

| Message | Correct |
| --- | --- |
| `Managed preflight refused: …` | Release, limits, origin, [Docker version](release.md#check-docker-before-publishing-a-port), [the office route's lock](release.md#lock-the-office-route) or a file under the engine directory. Nothing was recorded, so start again at once. |
| `The task directory already exists.` | Choose a new `TASK` path. |
| `Cannot connect to the database host.` | Address, port or firewall |
| `The database host answers.` | Login names, passwords, certificate trust, grants, the pool name or `watch-alias.key` |
| `Preflight failed checking vault.key.` | Exactly 64 lowercase hex digits without a newline |
| `Docker cannot find the image for …` | Run `managed/installed.py pull` |
| `Port … is already in use.` | Stop the program that holds the port |
| `Managed task failed during …` after services started | A `Managed service exit` line below it names the service. Without one, check the passwords in `ledger.dsn` and `tools.dsn`, which preflight does not try, and that `secrets.key` belongs to this `vault.json`. |

The database and Docker messages are a second look after the failure, so treat them as a pointer. Automatic replacements do not print them. If the supervisor was killed, containers can survive it. Follow [the steps after a crash](#restart-by-hand-after-a-crash) first.

The network worker keeps its own copy of `tailscale.yaml` from the first engine start. A later correction of that file alone has no effect. With the pool stopped, move the worker's own entry, the file in `$ENGINE/config` whose name ends in `tailscale.yaml`, out of that directory and start again. It then reads the corrected file. This follows from the worker's source and has not been rehearsed.
