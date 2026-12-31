# Install a managed pool release

The release is one archive with a SHA-256 digest. It contains the host commands, supervisor, guides and seven image references pinned by registry digest. The image layers stay in the registry. Keep the registry objects for every supported release, including the previous one. This procedure starts a private pool through a verified lease generation. **Gateway remains stopped by default.** Its ordinary bundle includes the dashboard and its tools panel. The [supervised Gateway](#opt-in-to-a-supervised-gateway) requires a compatible release and separate checks before use.

Use **canonical absolute paths** for every file and directory you supply. Use the real directory names throughout, without symlinks or `..`. Check the physical path with `realpath` on each existing input and on the parent of each new destination. A preflight refusal names the affected role, such as the input directory, task parent, Watch alias, sampler login or expected inventory.

The installed launcher reserves the three worker managers (39869, 39874 and 39875), Access API and SCIM (39871 and 39872), and optional Gateway (8317) with `net.ipv4.ip_local_reserved_ports` in the engine container's network namespace. This prevents earlier outbound connections from taking a listener's port. Docker must apply the setting before the engine starts. The supervisor checks the merged plan and the running namespace before starting peers. If verification fails, check Docker's support for namespaced sysctls. Keep any additional configured listeners, including the egress SOCKS port, outside the automatic client port range. Explicit binds remain possible. See [startup diagnostics](supervisor.md) for exit reasons and recovery.

The supervisor sets `III_EFFECT_FAILURE_WIRE_MODE=redacted` for Pools, Access, Ledger, Watch, Events (including its recorder) and the OnePassword backend when selected. The frozen engine project maps separate inputs to Events and OnePassword. Other backend workers must establish their own failure policy. This keeps free text out of thrown failures, which the SDK can record on execution spans even with trace payloads disabled. It does not filter fields a worker explicitly logs. The first release establishes this format for later readers. No disclosure has been demonstrated.

Preflight names the worker if either the generated task or the merged Compose configuration lacks the required setting. Before admission, the supervisor waits for each worker to register its own `::status` and internal `::failure-detail` functions. For the Events recorder, the pair is `events::on-log` and `events-recorder::failure-detail`, both owned by `events-recorder`. The supervisor lists registrations without requesting any failure details or calling a vault operation. If the wait expires, the task stops. These extra checks run only at startup, including each automatic replacement.

If preflight refuses the format or startup cannot confirm it, verify the archive and its pinned images together and retry in a fresh task directory. Use a compatible release that enforces the same format for rollback. Do not override the setting with `legacy`.

### Execution traces

The installed release declares `engineTracePolicy: "off-v1"`. Before the first engine start on a host the installer creates `$ENGINE/config/iii-observability.yaml` atomically and prints `New engine directory. Created its trace settings.` Two things must agree. The host control directory still holds `engine.unused`, which the installer removes before it starts the first engine there. And the engine directory shows no use: `config` is empty, and there is no `state/worker-state`, `state/events`, trace archive or `$ENGINE/engine-used`. The installer writes that last marker itself, out of reach of every service. Keep it with the persistent directories, also in backups and when you move them.

For a second, new engine directory on a host that has run another, for example after a rehearsal, add `--new-engine` to `start`. It is your word that no engine has ever used the directory. The checks on the directory still apply, but storage that is not mounted looks new too. Never put the option in a script or use it for a pool that has run. The installer keeps that marker only since this version. Before you move a pool that ran under an earlier release to a new host, create an empty `$ENGINE/engine-used`, owned by the administrator with mode 0600, and check on the new host that all four directories are mounted. Without the marker, unmounted storage there looks like a new pool. A volume mounted directly at `config` must not contain `lost+found`. Mount the volume at `$ENGINE` or higher instead. Keep the persistent directories when replacing the task. The standalone Compose example does not apply this policy.

On each later launch the installer holds the stopped host lock, checks the entry and atomically replaces it with sorted UTF-8 JSON in the same YAML file, preserving file ownership and permissions. The engine reads only this serialization. Its configuration worker writes block YAML again during registration. Formatting and comments do not survive. Unknown fields, duplicate keys, anchors, ambiguous numbers, templates and policy changes require reconciliation. During a verified legacy upgrade only, the installer replaces the stock service version placeholder with the pinned engine version.

Trace sampling is zero. Live spans and the SQLite trace archive are off. The observability worker, full-rate memory logs, log limits and metrics stay on their existing settings. Events needs the log subscriber and recent log records. You lose execution trees, timings and exception history. Explicit log fields, log access and previously stored traces are unchanged. Checks run at startup only, including automatic replacements. Keep the engine and its configuration private and do not edit them while running.

Check `traceCause` in the [operator history](supervisor.md#engine-trace-policy). `trace_archive_present` means there is prior trace storage to review offline. It does not prevent startup. Where an engine may have run, a missing, invalid or conflicting entry blocks the start. A missing entry has its own message, `Engine trace settings are missing`. Check that the engine storage is mounted, then restore the file from a backup. Reconcile it on the stopped host. Never delete the configuration to reset it.

## 1. Prepare the release on a trusted builder

Skip to step 2 if you received an approved archive. Use a clean Linux ARM64 GNU checkout at one reviewed commit with the locked dependencies installed. Use the pinned Node 26.15.0, Python 3.10 or newer, the proxy module's Go toolchain, a static C toolchain and BuildKit with Buildx. Use absolute physical paths without links. Set these inputs before running the commands.

- `RUNTIME` names a reviewed Linux ARM64 GNU image by repository and SHA-256 digest, with a shell, coreutils, Node 26.15.0, Python 3.10 or newer at `/usr/bin/python3`, CA certificates and matching Tailscale CLI and daemon. Use a clean image without inherited startup options, volumes or credentials. Include Python’s standard `ctypes` module for the build check.
- Supply the shared libraries too. The pinned Linux GNU Node binary needs `libatomic.so.1`, `libstdc++.so.6`, `libgcc_s.so.1` and glibc (the loader, libc, libm, libdl and libpthread). On Debian and Ubuntu install `libatomic1 libstdc++6 libgcc-s1 libc6` when preparing the base, before pinning its digest. The pinned engine and stock workers also use glibc and libgcc. Verify `node --version` prints `v26.15.0` in that image and on each host that runs the commands. All seven image builds run the same offline check and report a missing runtime library by name. Correct the base, pin its new digest and stage again.
- `III` is the pinned Linux ARM64 iii 0.28.0 executable. `TAILSCALE_WORKER` and `TAILSCALE_SHA256` are the executable and independently obtained lowercase digest from the [pinned Tailscale worker build](https://github.com/JustYannicc/workers/tree/24de0cd9c6e7009fe26e231137e98700c88358b7). Supply the [three stock archives and original receipts](../README.md#use-verified-stock-packages-offline) in `ARCHIVES` and `RECEIPTS`. No live cache or home directory.
- `SLACK_WORKER` is the executable `slack` from the stock slack 0.2.10 package for Linux ARM64. The address and both checksums are in `managed/slack_alarms.py`. The build refuses any other file. Every release carries it. It runs only after [an administrator turns it on](#send-watchs-alarms-to-slack).
- `NOTICES` names the reviewed dependency notices for the two proxy binaries. Check license and distribution rights separately. `VAULT_LABEL` is a public 1Password vault label safe to embed in an image. For a different compatible self-contained backend with independent workload identity, pack that worker instead, change `--backend` and omit `--vault`.
- `REPOSITORY` is a private registry and namespace, without tag or trailing slash. Configure registry authentication separately. Preserve untagged manifests. Keep all credential files and deployment inputs outside the build.

From the repository root, prepare fresh inputs. Stop at the first failure.

```sh
set -eu
umask 077
work=$(mktemp -d)
work=$(cd "$work" && pwd -P)
builder=examples/pool-runtime/managed/release.py
for worker in pools access ledger watch gateway events onepassword
do
  pnpm pack-worker "$worker"
done
mkdir "$work/proxy"
(cd examples/cliproxy && CGO_ENABLED=0 go build -mod=readonly -tags timetzdata -trimpath -o "$work/proxy/pool-proxy" .)
cc -O2 -static -o "$work/proxy/restrict" examples/pool-runtime/restrict.c
cp examples/cliproxy/CLIProxyAPI-LICENSE "$work/proxy/"
cp "$NOTICES" "$work/proxy/DEPENDENCY-NOTICES.txt"
python3 -IBS "$builder" stage --output "$work/stage" --runtime "$RUNTIME" \
  --iii "$III" --slack "$SLACK_WORKER" \
  --tailscale "$TAILSCALE_WORKER" --tailscale-sha256 "$TAILSCALE_SHA256" \
  --archives "$ARCHIVES" --receipts "$RECEIPTS" --proxy "$work/proxy" \
  --backend onepassword --vault "$VAULT_LABEL"
```

Add `--console ARCHIVE` to include [the console](#run-the-console), with the absolute path of the Linux ARM64 archive that `managed/console-release.json` pins. The version and target are in its address, `https://api.workers.iii.dev/download/ade/VERSION/TARGET`. The step checks both digests and adds an eighth image. Without the option the release has no console and is otherwise the same.

Expect `Stage SHA256` followed by 64 hex digits. Review the staged contents on private storage. Keep the tree immutable. The digest covers all relative paths, modes and file bytes. It cannot establish their provenance. Set `STAGE_SHA256` to that digest. The following command **pushes images** by digest. Run only with release authority. Build steps run without a network. BuildKit needs registry access for the base image and pushes.

```sh
python3 -IBS "$builder" publish --stage "$work/stage" --sha256 "$STAGE_SHA256" \
  --repository "$REPOSITORY" --output "$work/release.tar.gz"
```

Expect `Release SHA256` and a fresh archive. Partial pushes can survive a failure. Never assemble a release from them. Retain the exact source revision, input provenance, registry objects and release digest independently. Rehearse this archive and its predecessor with disposable inputs before approval. Transfer the approved digest through a trusted channel separate from the archive.

## 2. Verify and unpack on each host

Use the same verified archive for provisioning, recovery and runtime. The hosts need Python 3.10 or newer and Node 26.15.0. Only runtime needs a dedicated Linux ARM64 Docker host with Compose v2, normal numeric UID mapping and tmpfs with POSIX ACLs. The Linux rehearsal uses Docker Compose 2.38.2. Check the version with `docker compose version --short`. The release sets `propagation: rprivate` and `create_host_path: false` on private inputs. Compose 2.38.2 omits the false flag from rendered JSON. The supervisor requires the private propagation marker and refuses an enabled flag or unknown bind options. If preflight reports a bind options failure, check the Compose version and rendered mounts. Never create an empty directory for a missing file.

Run as the host administrator with a trusted PATH and local daemon. Set `ARCHIVE` to a stable private copy, `RELEASE_SHA256` to its independently approved digest and `RELEASE` to a new absolute directory under a trusted parent. Use a fresh directory even for rollback.

```sh
set -eu
umask 077
test "$(sha256sum < "$ARCHIVE" | cut -d ' ' -f 1)" = "$RELEASE_SHA256"
mkdir -m 700 "$RELEASE"
tar -xzf "$ARCHIVE" --no-same-owner -C "$RELEASE"
cd "$RELEASE"
test "$(node --version)" = v26.15.0
```

Expect `release.json` with seven pinned images. Keep the unpacked release immutable to the services. No checkout or dependency installation is needed. The `guides` directory holds the worker configuration references. On the runtime host only, preload all seven images now. Expect a successful pull for each digest.

```sh
python3 -IBS managed/installed.py pull
```

For a database with a private CA, provision trust on the setup and runtime hosts and in the pinned runtime image before starting. Keep `sslmode=verify-full`. The supervisor passes a minimal environment to setup commands. It does not forward an interactive shell's `NODE_EXTRA_CA_CERTS`. Use Node 26.15.0 on a trusted administrator-controlled PATH. For example, provide a `node` launcher that sets `NODE_EXTRA_CA_CERTS` to an absolute, protected PEM bundle and executes the real pinned binary by absolute path with all arguments unchanged. Include the trust bundle and equivalent Node configuration in the runtime image too. Check trust from each process independently.

## 3. Provision while stopped

On the provisioning host follow [database steps 1 and 2](database.md) including the role table. Use the same variables, with `DB_FILES` holding the private files there. For an upgrade from an earlier grant store only, run the migration first. Expect `migrate-grants complete`.

```sh
POOL_DATABASE_URL_FILE="$DB_FILES/owner.dsn" node commands/database.mjs migrate-grants
```

For every installation set the original pool name and 32-byte binary alias file. Run the following command with all workers stopped. Expect `init complete`.

```sh
export POOL_NAME
export POOL_WATCH_ALIAS_FILE="$DB_FILES/watch-alias.key"
POOL_DATABASE_URL_FILE="$DB_FILES/owner.dsn" node commands/database.mjs init
```

For the other database steps replace `workers/pools/src/setup/NAME.ts` with `commands/NAME.mjs`. The supervisor runs the two-login check, scope check, generation checks and startup grants itself. Keep owner and recovery credentials off runtime hosts. For recovery use `recovery/README.md` on the fenced source and isolated restore host. From the archive root use `psql -X -v ON_ERROR_STOP=1 -f recovery/examples/reader.sql` to prepare the disabled reader, then `psql -X -v ON_ERROR_STOP=1 -f recovery/examples/enable-reader.sql` only during each fenced read. Disable login again after every attempt, including failures. The packaged command is `node recovery/restore.mjs` with `capture`, `check` or `check-telemetry`. The last command covers telemetry only. Record the first tracked restart quarter independently as `restartFrom`. A new pool without a completed telemetry quarter holds with `coverage_gap`. A startup check cannot detect rollback of all stores.

## 4. Start on the runtime host

Run as root on one dedicated host. Reserve the persistent [host control directory](supervisor.md#3-start-one-task) at `/var/lib/managed-pool` across installs, replacements and rollbacks. After a failed start or an unverified stop, [reconcile the recorded project](supervisor.md#5-reconcile-a-blocked-host) before starting again. A failed first start needs nothing else: [correct the mistake and start again](supervisor.md#repeat-a-failed-first-start) with the same engine directory.

Stage the files in [supervisor step 2](supervisor.md#2-stage-the-inputs) under `INPUTS`. The archive includes `guides/access.md` for `access.json`, `guides/watch.md` for `watch.json`, `guides/proxy.md` for the authorized slots in `accounts.json` and `guides/pools.md` for pool settings. Use the release commands here when a reference shows checkout paths.

Write `egress.json` as one JSON object. Set `route` to the Tailscale route name, `port` to its integer loopback SOCKS port, `exits` to an object mapping each allowed exit name to an array of its expected public IP addresses and `hosts` to the exact lowercase destination names required by the active providers. Match `expect_addresses` and the route probes in `tailscale.yaml`. Verify the observed exit address differs from the direct address. Never allow direct fallback.

**Block the direct way to the providers,** also with [the route's lock](#lock-the-office-route). The pool does not check this. It compares its exit address about every five seconds and not before each connection. If the Tailscale worker is ever wrong about its own line, only this block keeps new connections from leaving directly until the pool notices, usually within 6 seconds and at most 15.

- Deny outgoing connections by default, over IPv4 and IPv6, for the host and for every container network, including those Docker creates later. Each launch gets a new network, so a rule for one bridge or subnet misses the next. Name the exceptions. A list of blocked provider addresses is not enough, because they change.
- The Tailscale daemon runs in the engine container as user 10001 and needs a way out of its own, and the worker fetches the page at `check_url` directly too. Allow them the addresses they need, never everything for that container or user.

Check it after the first start, before you sign in the first account, and again after every change to the firewall. Use an image with `curl` that you trust as `IMAGE` and the engine container's ID as `ENGINE`. Replace `example.com` as described below:

```sh
curl -4 --noproxy '*' --connect-timeout 5 -o /dev/null https://example.com/
docker run --rm IMAGE curl -4 --noproxy '*' --connect-timeout 5 -o /dev/null https://example.com/
docker run --rm --network container:ENGINE --user 10001:10001 IMAGE \
  curl -4 --noproxy '*' --connect-timeout 5 -o /dev/null https://example.com/
```

1. Run the third command with the address in `check_url`. It must exit 0. Otherwise the test proves nothing.
2. Run all three with every name in `hosts`, once with `-4` and once with `-6`. Exit 7 or 28 means closed. Exit 6 means that the name has no address of that kind or did not resolve, so nothing was tested. **Any other result means open**, also a TLS error or an HTTP status.

Use the same `POOL_NAME`. Set `TASK` to a fresh path under private administrator-owned tmpfs as in supervisor step 3. Set `ORIGIN` to the canonical HTTPS console origin without a trailing slash. Set `ENGINE` to a separate administrator-owned absolute directory, mode 0700. Use only letters, digits, dots, underscores, dashes and slashes in these paths. Fence any prior engine before attaching its storage.

- Under `ENGINE` supply writable persistent `state`, `vault`, `config` and `data` directories owned by 10001, mode 0700. Restore `vault/vault.json` owned by 10001, mode 0600, with the matching worker-backed records and grants exclusive to Pools. The `data` directory mounts at `/opt/pool/project/data`. Leave the Tailscale state paths at their defaults and preserve both `data/tailscale-egress` and `data/tailscale` with Events, stock state, configuration and vault data through replacements. Prevent concurrent writers independently of the database lease.
- Supply `secrets.key` in the stock master key format, `tailscale.yaml` for the guarded userspace route with loopback SOCKS and no direct fallback, which the release [locks](#lock-the-office-route), and for 1Password the `bootstrap` token file. These are nonempty regular single-link files directly under `ENGINE`, owned by 10001, mode 0600. They mount read-only. The engine's child workers share the engine UID. Confirm the verified exit and backend records separately.
- Set `LIMITS` to a JSON file with one entry each for `engine`, `proxy`, `pools`, `access`, `watch`, `ledger` and `gateway`. Each value is an object with a numeric `cpus` limit from 0.01 to 1024 cores and a positive integer `memoryMiB`. Size every service from measured peak demand for the route count, including Watch's minute evaluation. Budget for simultaneous peaks, startup and shutdown. There are no default sizes.
- For Watch alone, start with `"watch": {"cpus": 2, "memoryMiB": 2048}` and make two distinct cores available. PostgreSQL and other services need their own budgets. Use [Watch’s Linux measurements](../../../workers/watch/README.md#sizing-watch-on-linux) for your window count and forecast size. Watch allows 20 seconds per read. A slower host can time out on the largest question.
- Once the Gateway dashboard is available, after setup and after a restart, time the first gauges on Models, then **Show forecast** and **Plan** separately. Try the maximum addition with fresh readings and full history. Repeat after learning ends. If a plan runs close to the deadline, ask about fewer people at a time. If the gauges or current forecast are also slow with the planner free, give Watch more CPU or reduce the pool size.

```sh
python3 -IBS managed/installed.py start --engine "$ENGINE" --limits "$LIMITS" \
  --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME" --origin "$ORIGIN"
```

Record the project and generation. Read the [private host history](supervisor.md#read-the-private-host-history) during startup and after shutdown, even if Pools never registers. Readiness does not confirm a quota capture. Verify a regular reading separately when sampling is expected. Expect the engine dependencies first, then proxy liveness, Pools recovery, Access readiness, startup grants, Ledger and Watch, then `Managed pool ready at generation N. Gateway remains stopped.` The foreground supervisor closes readiness on loss. Follow [supervisor step 4](supervisor.md#4-observe-and-stop) from a separate terminal for independent observers, alarms, TERM, deadlines and failure cleanup. Set up the packaged [outside reader](outside-reader.md) before the first start. Confirm a missing or stale reading and a reported delivery failure reach the alarm destination. Watch reports capacity and delivery separately. The bundle includes the sender. Actual posts need [the packaged Slack worker turned on](#send-watchs-alarms-to-slack) and a destination. Start with `delivery` set to `null` until you have provisioned and checked them as in `guides/watch.md`. A false `deliveryFailed` flag alone does not confirm a post. For minute quota history follow the procedure below.

### Opt in to a supervised Gateway

Add `--profile supervised-front` to the installed `start` or `upgrade` command only on a dedicated, trusted host. The verified manifest must declare `"managedGateway": true`, and the host needs a [Docker that protects published ports](#check-docker-before-publishing-a-port). Without this option the supervisor starts six services and publishes no ports, except the [provisioning port](#publish-the-provisioning-port) if you ask for it. Rehearse the exact release, including the two shutdown replies below, before routing traffic.

**Trust Gateway with the entire pool.** It connects to the same trusted iii engine as the vault backend. A faulty or compromised Gateway can read plaintext metered keys and read, replace or delete every credential record. Its separate UID and read-only socket mount do not restrict calls on that engine. Keep both managers and the console private to administrators.

The engine owns the network namespace. Docker publishes only `127.0.0.1:18317` on the host to TCP port 8317 there, with `--console` the [console port](#publish-the-console-port), and with `--provisioning` the [provisioning port](#publish-the-provisioning-port). Keep unrelated containers off the project bridge and restrict host and bridge access. A listener bound to all task interfaces can be reached directly on the bridge. Supply TLS and authentication at the intended boundary. Do not publish the other two managers or expose port 8317 publicly.

1. Wait for `Gateway supervised separately.` after writer readiness. An unconfigured Gateway listens on task loopback at `127.0.0.1:8317`. Its private readiness check can pass while host requests still fail.
2. Through the trusted engine's configuration interface, review the `gateway` entry. Keep `instances` and `caps` empty. Set `listen` to `0.0.0.0:8317` and persist the change for replacements. A live listener on task loopback waits in `awaiting_configuration` until you configure it. Other startup problems have a 90-second limit. Never start a second Gateway alongside it.
3. Check `/var/lib/managed-pool/operator/front.json` against the active host run, launch ordinal and generation. Require a recent `serving` event with `available` true and HTTP 200 with `{"ready":true}` from `http://127.0.0.1:18317/readyz`. Verify sign-in and a synthetic turn separately. A host-only pause can withdraw the supervisor's readiness while the writer still admits valid traffic.

While the writer recovers, a negative readiness reply sets `available` false. The supervisor checks again about once a second. After 30 seconds of negative replies with a healthy writer, it records `prolonged_unavailability`. The same Gateway can return to service. The first alarm stays in `firstAlarm` even after recovery. An unreadable probe sets `probe_unknown`. After 30 seconds without a complete reading during service, the supervisor retires the Gateway.

The engine gives a reconnecting Gateway a new worker ID. Check for `reconnecting` followed by `reconnected`. The supervisor accepts a new ID only after the old registration is gone and the same container, process, mounts, project and listener pass inspection again. Duplicate registrations or a changed container close the front immediately.

A terminal Gateway fault closes that front and records the first alarm. It does not spend a launch or restart a healthy writer. At a stop the supervisor keeps Gateway until the writer has ended, so that [running answers](supervisor.md#running-answers) finish. On withdrawal it signals Gateway, escalates to KILL after five seconds and verifies exit, removal and socket detachment before cleanup. If cleanup is unverified, preserve the project and [reconcile the blocked host](supervisor.md#5-reconcile-a-blocked-host). Check for surviving processes even if the supervisor itself has died. Each replacement uses a fresh Gateway and socket volume. Expect a gap. To return to six services, stop cleanly and omit the profile on the next start.

On a planned stop, verify that a running answer finishes and that a new request gets 503 with `Retry-After: 5`. Then [end a stop in a hurry](supervisor.md#end-a-stop-in-a-hurry) and verify that a handed-off HTTP request awaiting headers receives a 502 with `x-should-retry: false`. The hosted rehearsal checks the same for an upgrade awaiting its 101, which takes a frozen writer. A reset fails this check. An already open WebSocket can only be cut. Never automatically replay a turn after a lost response or a possibly completed write.

### Lock the office route

Tailscale's own program connects straight from the host whenever none of its peers has a route to an address. That is so while an exit's key has expired, while its approval is withdrawn or it was deleted, while the pool's own node is signed out, and for a moment after each start. The pool notices and closes, but a request can be faster. The lock leaves that program no such way: the kernel lets it open TCP connections to a small proxy beside it only, which leads to Tailscale's control server and relays.

**The release switches it on by itself.** There is nothing to set in `tailscale.yaml`, an upgrade changes no stored settings, and no call to the running pool can switch it off. An earlier release ignores it, so the way back stays open. The pool asks the running route for its lock before every connection and opens none without it.

It needs three things from a site:

- **Linux 6.7 or newer with Landlock** on every host that runs the pool. `start` and `upgrade` refuse a kernel without it before anything on the host changes.
- **A Tailscale network that does not require its machines to send logs.** With [network flow logs](https://tailscale.com/kb/1219/network-flow-logs) switched on, a locked route stays down, because its program cannot send any. The pool then waits, closed, and the route's `reason` says why. It serves again by itself once they are off.
- **The address page on port 443.** The page at `check_url`, if a site runs its own, cannot be on another port: a locked route can be asked for 443 only and stays down otherwise.

A `tailscale.yaml` that differs from the documented one can hold older values this release's Tailscale worker does not start on: a route name that begins with a digit or is longer than 32 characters, `check_seconds` over 3600, `switch_back_minutes` over a year, or an `auth_key` whose secret has `tskey-` in its name. A relative `state_dir` now counts from the project folder, where the pool's node would have to sign in again. Correct such values before the upgrade.

**Check all three before you stop a running pool for an upgrade.** Run this from the new release's directory as root, on the host where the old pool serves. It changes nothing:

```sh
python3 -IBS managed/office_lock.py
```

It ends with exit code 0 when this host can run the release. Otherwise it names what is missing. If no running pool answers it can check the kernel only, and says so. Then look in the Tailscale admin console yourself whether network flow logs are on, and at the port in `check_url`.

**Keep the firewall.** The lock covers TCP. Tailscale reaches the exits over UDP, so that stays open to its program, and the lock says nothing about the host's other programs.

### Check Docker before publishing a port

`--profile supervised-front`, `--console` and `--provisioning` publish ports on the host's `127.0.0.1`. Only some versions of Docker Engine keep other machines away from them:

| Docker Engine | A port published on `127.0.0.1` |
| --- | --- |
| Before 28.0.0 | [Machines on the same network segment can reach it](https://docs.docker.com/engine/network/port-publishing/). |
| 28.0 and 28.1 | Protected, but see firewalld below |
| 28.2.0 to 28.3.2 | Other machines can reach it [after a firewalld reload](https://github.com/moby/moby/security/advisories/GHSA-x4rx-4gw3-53p4). |
| 28.3.3 to 29.9.2 | Protected, but see firewalld below |
| 29.9.3 and newer | Protected |

`start` and `upgrade` with any of these options refuse versions before 28.0.0 and from 28.2.0 to 28.3.2, and a version they cannot read. The message names the version found and the versions allowed. Nothing on the host has changed by then. A pool that publishes no port starts on any version.

**Before you stop a running pool for an upgrade,** run `env -i PATH="$PATH" HOME="$HOME" docker version --format '{{.Server.Version}}'`. It asks the same Docker as the launcher. The check runs only on `start` and `upgrade`, so a running pool and its automatic replacements go on with the Docker they have. If the version is refused, stop the pool cleanly, update Docker and then upgrade. A refused upgrade leaves the way back open: the previous release starts as before. An earlier release may start on an affected Docker without a word, and its ports are then open as described above.

The launcher checks the version only. It does not see what else lets other machines in:

- Leave `allow-direct-routing` off, `DOCKER_INSECURE_NO_IPTABLES_RAW` unset and `iptables` on. In `default-network-opts` set neither the gateway mode `nat-unprotected` or `routed` nor `trusted_host_interfaces`.
- Before 29.9.3 Docker [does not restore its rules](https://github.com/moby/moby/pull/54113) when firewalld is stopped, or started after Docker. Other machines may then reach the ports. The launcher still allows these versions. Use 29.9.3 or newer on a host with firewalld. Otherwise stop the pool cleanly and restart Docker after either.

### Publish the console port

The engine has a third worker manager on port 39875 for iii's console. Unlike the other two it has an access list. It listens on task loopback and admits no session. Add `--console` beside `--profile supervised-front` on `start` or `upgrade` to publish it at `127.0.0.1:18375` on the host. Every generation of that supervisor uses the same address, so an open console reconnects after an automatic replacement. The option applies to one start. Without the supervised profile the launcher refuses it before touching the host.

This publishes the port only. [Run the console](#run-the-console) separately. Gateway then offers it the Models page. A different client connects with `III_URL=ws://127.0.0.1:18375` and `III_NAMESPACE=console` and names the pool's functions with the `default` namespace. Gateway answers its panel and mode calls only if its worker name starts with `browser:`, as a console tab's does.

A session may call the team panel reads, `gateway::pool::mode`, `engine::functions::list` and `engine::workers::list`. It may observe `engine::on-workers-changed`, and use the console's own functions (`ade::*`, `iii::console::*` and each tab's handlers) in its own namespace. Beyond announcing itself, calls to everything else are refused, including secrets, the vault backend, configuration, Compose, state, Pools, Watch, Ledger, Access, logs and traces. Observing anything else is refused too, the panel reads included. Settings pages in the console therefore fail.

Gateway decides who connects, what a session registers and what it observes. **Without a running Gateway nobody gets in.** A session already open then loses the panels and can neither register nor observe anything new. It keeps the two engine listings, what it already observes and the console's own functions. [Restart the console](#run-the-console) and reload its page after a Gateway outage, since a refused observer is not asked for again. A session can hold names and functions only in the `console` namespace. It cannot take the name of a pool worker or register one of its functions, even while that worker restarts. A connection that carries a browser `Origin` is refused, so a website cannot use the port directly.

While the port is published the supervisor reads the pool's registrations by name in the pool's own namespace. What sessions register in `console` or say about themselves does not enter its decisions.

**The port has no sign-in.** Any process on the host can connect, and so can a container on the project bridge. A script running in the console page has the same access as the page. **Publish it only where you trust every process on the host as an operator of the pool.** Gateway's checks narrow what a session reaches. They do not protect the pool's availability, because iii 0.28.0 sets no limits per session:

- A session can load the engine, Gateway and Watch until model traffic suffers, or use up the engine's memory, which ends the running pool. While such a session is connected, credential reads can fail. While Gateway hangs, waiting connections are not limited either.
- A session can send telemetry frames. It can add false log records, metrics and spans under any service name, and push real records out of the engine's memory. Events accepts only signed audit deliveries. Do not treat engine logs as evidence while the port is published.
- A session sees every connected worker's name, namespace, description, version, runtime, operating system, address, isolation, status, connection ID, connection time, and number of functions and running calls. The function listing shows it only what it may call.
- The engine serves its channel addresses on every listener without asking Gateway. Opening one takes the random ID and key of a channel that is already open. A session can neither create a channel nor learn a key through this port.
- Sessions share the `console` namespace and are not protected from each other. One can call another tab's handlers or take the console's own name while the console is down, which leaves the page empty. Gateway refuses a session's offer of a script for the console's tabs, so the console's own extra pages are missing.

To cut sessions off, stop cleanly and start without `--console`.

### Run the console

A release staged with `--console` contains iii's own console at the version pinned in `managed/console-release.json`. It runs beside the pool in a Compose project of its own, `managed-pool-console`. The supervisor neither counts, stops nor waits for it. The host needs **Linux 6.7 or newer with Landlock**, and the runtime base needs glibc 2.39 or newer, as in Ubuntu 24.04. On a kernel that cannot confine it the console does not start and says why, and its image fails to build on an older base. The pool itself needs neither.

Start the pool with `--profile supervised-front --console` first. Then run on the same host:

```sh
python3 -IBS managed/installed.py console
```

Expect `The console answers on this host at http://127.0.0.1:3113`. The address opens the Models page. The console has no sign-in, so it listens on host loopback only. Forward local port 3113 to `127.0.0.1:3113` on this host from the administrator's computer, with OpenSSH's `-L` option or your usual remote access, and open `http://localhost:3113` there.

To serve it under a private HTTPS address instead, put your own proxy with sign-in in front of port 3113 and add `--origin` with that exact address, such as `https://console.example.org`. Without it the console refuses the name. Forward WebSockets, keep the `Host` header and admit administrators only.

The container shares the host's network because the port is on host loopback. Before the console starts, its entry point gives up the rest of the network for good. It may connect to TCP port 18375, listen on port 3113 and open ordinary TCP sockets over IPv4, and nothing else. The model listener, the registry and the web are out of its reach. The host's firewall covers what this leaves: the rule names ports, not addresses, so block port 18375 to other hosts, and let nobody reach a port of this host that it does not serve on purpose. The container runs as 10011:10011 with a read-only filesystem, no capabilities, no mounts, no secrets and 256 MiB of memory.

- **During an automatic replacement** the open tab loses its connection, connects again and reads every panel again until the new pool answers. Nobody needs to reload it. Some panels wait longer: subscription balances need a closed quarter-hour.
- **When the console dies** Docker starts it again and the open tab returns. Models are not affected. Its tabs are not kept: it opens on the Models page again.
- **An empty page** means that no Gateway offers it. Check that the pool was started with `--console` and that Gateway is running. Then run the command above again, which restarts the console, and reload the page. If it stays empty, the console once failed to fetch the page from this Gateway and will not ask it again. A clean stop and start of the pool offers it anew.
- **No answer on port 3113** within a minute usually means that there is no pool to connect to. The console waits for one and answers after about three minutes without. `docker logs managed-pool-console-console-1` has its reason, including a port 3113 in use and an unsuitable kernel.
- The console's other pages, such as Workers, Traces and Settings, are not for this pool. They need functions the port refuses and show errors.

After an upgrade, run the command from the new release to replace the console. After a rollback the newer console may stay. A release from before the port leaves it without a connection. Remove it with `python3 -IBS managed/installed.py console --stop`, which leaves the pool alone.

### Send Watch's alarms to Slack

Off by default. Without `--slack` the engine runs the same processes, with the same mounts and ports, as a release without it. With it, Watch's alarms and weekly digests go to one private channel. The [outside reader](outside-reader.md) is still needed: a dead pool cannot send anything.

1. **In Slack,** create an app for this pool alone. Give its bot the single right `chat:write` and install it. Leave Socket Mode, events, interactivity and user rights off. Create a private channel for administrators, invite the bot and copy the channel ID from the channel's details. It starts with `C` or `G`.

2. **Store the bot token** as the host administrator. The command reads it without showing it. The folder belongs to the engine's user.

```sh
install -d -o 10001 -g 10001 -m 700 "$ENGINE/slack"
(umask 077 && read -rsp "Bot token: " token && printf '%s\n' "$token" > "$ENGINE/slack/token")
chown 10001:10001 "$ENGINE/slack/token"
```

3. **Name the channel** in `delivery` in `$INPUTS/watch.json`, as described under Operations channel in `guides/watch.md`. Watch binds its queue to the first channel. It refuses to start with another one later.

4. **Stop cleanly** and start with `--slack` added to your usual command and a fresh task directory. It works with every other option. Repeat it on every later start.

5. **Send a test.** Set `PROJECT` to the `managed-…` name the supervisor printed and use your channel ID. Expect `"ok": true` and the message in the channel.

```sh
engine=$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.service=engine")
docker exec "$engine" iii --no-update-check call slack::chat::post-message \
  --json '{"channel":"C0123456789","text":"Test from the pool. No action needed."}' \
  --engine ws://127.0.0.1:39869 --no-follow
```

**Slack never holds the pool up.** With a wrong token, no token or no connection to Slack the pool starts, serves and replaces its writer as usual. The start says `Slack has no usable token` if the file is missing, empty, larger than 512 bytes or not private to UID 10001. Watch keeps each message, tries again after 30 seconds and doubles the wait up to six hours. Until the message is accepted its health file shows `deliveryFailed: true` and the outside reader says `Watch could not deliver a notice`. After twelve attempts Watch gives that message up. Its guide says how to reconcile the queue.

| The test answers | Do this |
| --- | --- |
| `invalid_auth`, `token_revoked`, `account_inactive` | Store a valid token, then stop and start |
| `missing_scope` | Give the bot `chat:write`, reinstall the app, store the new token, then stop and start |
| `not_in_channel`, `channel_not_found` | Invite the bot to the private channel and check the ID |
| `error sending request` | Allow outbound HTTPS from the engine container to `slack.com`. An intercepting proxy does not work, because the worker trusts public certificate authorities only |
| `function_not_found` | The worker has no usable token, or the pool was started without `--slack` |

**Only a start reads the token,** an automatic replacement included. To change it, replace the file, then stop and start. Leave the `slack` folder itself in place while the pool runs. To turn Slack off, set `delivery` to `null`, stop cleanly, start without `--slack` and delete the token. Revoke it in Slack too. A release from before this option refuses `--slack`. Leave it out for such a rollback.

**What this adds.** One more process in the engine container holds the token and reaches `slack.com`. The token is in that process's environment and in the file, not in settings, arguments, logs or task files. The worker is the complete stock one. Everything trusted on the engine can call all its functions, but only with the rights the token has. That is why the app gets one right and is used for nothing else. Members, the console port and Gateway's routes do not reach it. Nothing comes in from Slack: each start with `--slack` drops the worker's stored settings and blanks everything that could let messages in. Keep the engine's settings closed to others, because a caller already trusted there could set them again until the next start. Messages say what the Watch guide describes. The request to Slack also carries the random ID of Watch's connection, which the message does not show.

### Publish the provisioning port

A directory can create people and teams in the pool, change them and take them out over SCIM. Access answers it on a port of its own, 39872, which listens on task loopback only. Add `--provisioning` to `start` or `upgrade` to publish it at `127.0.0.1:18372` on the host. The option needs neither the supervised Gateway nor the console and works beside both. Without it nothing changes and the port stays private.

Only this one listener moves. Access's internal API on port 39871 stays on task loopback, also with the option. The port knows `/scim/v2/Users` and `/scim/v2/Groups`. Without the right bearer every request gets 401, whatever its path. With it, any other path gets 404. The guide `guides/access.md` describes the requests.

**Whoever holds the bearer decides who gets access,** administrators included. Generate it as that guide says and store only its digest in `access.json`. Changing it takes a stop and a start.

**The port speaks plain HTTP and has no limits of its own.** Any process on the host can connect, and so can a container on the project bridge. While the pool is stopped or being replaced nothing holds the port, and any process on the host could take it and collect the bearer from the next request. It would also keep the pool from starting. **Publish it only where you trust every process on the host.** If anything else ever held the port, change the bearer and check the administrator group.

The host needs a [Docker that protects published ports](#check-docker-before-publishing-a-port), as for the other two.

Put a trusted ingress in front of the port before a directory uses it:

- Terminate TLS there and forward to `http://127.0.0.1:18372`. Never publish the port on another address.
- Forward only `/scim/v2/Users` and `/scim/v2/Groups` with everything below them, unchanged. Use a different name or address than for models.
- Admit only the directory's own connector, by network rule or client certificate. Limit connections, request rate and size. Access accepts bodies up to 1 MiB. Too many open connections would also hold up its internal API, and with it model requests.
- Let the connector send one request at a time, or a few. Every request with the bearer, reads included, waits for the same lock as the check of a model key.
- **Log neither headers nor bodies.** The header carries the bearer, the body names people. The query of a read can name a person too, so leave it out as well.
- Do not let the ingress repeat a request that writes.
- Stop forwarding while the pool is stopped on purpose.

Every generation of that supervisor uses the same address, so the connector needs no change after an automatic replacement. Until the new Access runs, connections are refused or cut. A write cut off there may still have been committed, and so may one answered with 500. Let the connector read the person or group before it repeats the write.

Test it on the host with a made-up person. Set `SCIM_BEARER_FILE` to the private file with the bearer, so that it reaches neither the shell history nor the process list, and `TASK_PARENT` to a private directory outside the task.

```sh
umask 077
: "${SCIM_BEARER_FILE:?}" "${TASK_PARENT:?}" &&
  bearer=$(cat "$SCIM_BEARER_FILE") && [ -n "$bearer" ] &&
  printf 'header = "Authorization: Bearer %s"\n' "$bearer" > "$TASK_PARENT/scim.curl"
unset bearer
scim() { curl -sS -K "$TASK_PARENT/scim.curl" -H 'Content-Type: application/scim+json' "$@"; }
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18372/scim/v2/Users
scim -w '\n%{http_code}\n' http://127.0.0.1:18372/scim/v2/Users -d '{
  "schemas": ["urn:ietf:params:scim:schemas:core:2.0:User"],
  "externalId": "made-up-person", "userName": "made-up-person", "active": true}'
```

Expect 401 from the first request and 201 with an `id` from the second. Set `ID` to it, delete the person and expect 204, then remove the file with the bearer.

```sh
scim -o /dev/null -w '%{http_code}\n' -X DELETE "http://127.0.0.1:18372/scim/v2/Users/${ID:?}"
rm "$TASK_PARENT/scim.curl"
```

The option applies to one start. To close the port, stop cleanly and start without `--provisioning`. A release from before the option refuses it, so leave it out for a rollback. The port is then gone and the directory cannot reach the pool, but the people and teams it created stay as they were. **Nobody is taken out while the port is closed.**

### Turn on minute sampling

**Sign in subscriptions before you start.** To enable sampling for Codex or Claude subscriptions, you need their signed-in records in the vault. The administrator sign-in route described in `guides/pools.md` needs a Gateway entry point. The default command keeps Gateway stopped. Do not start it manually. The archive has no standalone sign-in flow. Check the [supervised Gateway prerequisites](#opt-in-to-a-supervised-gateway) before using that profile. Without a verified sign-in route, leave subscriptions that still need sign-in out of the initial configuration.

Run the following from the unpacked release. Keep admission closed. Leave both switches off if you do not want snapshots or sampling. Use only one switch at a time.

1. **Prepare the accounts and grants.** For each authorized account put its local slot name, provider, models, restrictions and plan settings in `$INPUTS/accounts.json` following `guides/proxy.md`. Include quota buckets and sharing, and metered limits for service slots. Confirm observed quota windows for every included subscription with the check in step 3. For a Gemini service slot follow `guides/GEMINI.md`. A valid service grant and an observed empty activation suffice for the configured ceilings, even while disconnected. This does not call the provider or enable inference. This release has no managed service enrollment route. Verify the corresponding vault records and grants before starting. Create the `pool_sampler` login alongside the other PostgreSQL roles in step 3. Owner initialization creates Watch history and grants the sampler its history and lease privileges. Reserve one additional connection. Do not put an owner login on the runtime host.

2. **Start the first generation with snapshots only.** Use this instead of the ordinary start above. It needs neither a declaration nor a sampler URL file. After routing and Access are ready the supervisor runs `grant-sampling` as `pool_writer`, granting the route read and `MAINTAIN` on the policy audit table. Keep the supervisor running.

```sh
python3 -IBS managed/installed.py start --engine "$ENGINE" --limits "$LIMITS" \
  --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME" --origin "$ORIGIN" --snapshot-only
```

Expect `Sampling off: snapshot-only mode` and a ready generation. Check the next fresh Watch heartbeat for `sampling: "not_configured"` and `mode: "snapshot_only"`. This confirms Watch saw the writer’s choice. A missing or unconfirmed mode still leaves missing-capture alarms enabled. Check the [writer snapshot](README.md#read-the-writer-with-service-logs-off) and database initialization if this persists. Existing incidents stay open. Investigate delivery failures separately. The snapshot cannot supply Watch history by itself.

3. **Draft in a second terminal.** Set `PROJECT` to the exact `managed-…` name printed by the running supervisor. Use the same absolute `TASK` and `INPUTS` paths. The writer checks inventory after vault activation and the first successful Ledger pass, then at second 35 of each UTC minute. Allow up to 20 seconds for the probe plus a publication tick (one second). The status command should say `Sampling off: snapshot-only mode`. This verifies the mode and lease only. Run the draft check below before requesting a file. This example requests seven days from now. Use Unix milliseconds and at most 30 days.

```sh
set -eu
umask 077
node commands/sampling-status.mjs "$TASK"
validFrom=$(node -p 'Date.now()')
validUntil=$((validFrom + 7 * 86400000))
python3 -IBS managed/installed.py draft-inventory --project "$PROJECT" \
  --valid-from "$validFrom" --valid-until "$validUntil" --check
python3 -IBS managed/installed.py draft-inventory --project "$PROJECT" \
  --valid-from "$validFrom" --valid-until "$validUntil" --output "$INPUTS/draft.json"
```

Both commands run the bundled reader in that project's Pools container using its pinned accounts and private proxy snapshot. Use the same unpacked archive as the supervisor. The command checks the exact Pools image. `Draft checks passed. No file written.` means that observation can supply a draft. The write takes another snapshot and checks again. Neither operation calls a provider.

On a cold start repeat the check after the next probe at second 35 UTC has had 21 seconds to finish and publish. Both commands exit 1 with `subscription_windows_missing count=N` if N subscription accounts lack current connected quota windows. The count identifies neither the accounts nor the cause. A credential rotation can temporarily leave windows unavailable. The count can clear on the next successful observation. A slot still serving with fresh windows after a deferred rotation (`not_rotated` on the active capability read) appears connected in the passive snapshot and does not count as missing for that reason.

The archive alone cannot distinguish rotation from disconnection. With a verified Gateway entry point, check `pools admin status <account> --url <same-origin>` as described in `guides/pools.md`. For `pending`, a sign-in or credential change may still be running. Recheck status after it finishes. For `uncertain`, follow the reconciliation instructions before trying again. A disconnected subscription needs a fresh sign-in. Waiting for a probe cannot sign it in. If status is `connected` but the refusal persists, verify plan access and quota availability. Repeat the draft check after a fresh observation. If an account cannot supply windows, omit it from `accounts.json` before starting a fresh snapshot-only task. Never remove a pinned slot from the draft alone. For a generic failure verify the project, matching release, snapshot availability, validity interval and private output path.

4. **Review privately.** The new file is owned by the host administrator, mode 0600 inside the 0700 input directory. The command refuses an existing output. It prints a confirmation and never logs the draft. The file contains the schema, pool name, validity interval, local account and provider identifiers, service and inactive flags, model names and restriction flags, bucket names, sharing, Claude window names and unsupported flags where applicable. It contains no credentials or balances. Compare every entry against the authorized plans, including shared limits and optional Claude windows. Retain unsupported slots. Do not approve a draft just because it matches the proxy.

5. **Enable on a replacement.** In the second terminal, after review and before sending TERM, run the following.

```sh
mv -T "$INPUTS/draft.json" "$INPUTS/expected-inventory.json"
```

Stage `$INPUTS/sampler.dsn` separately, a private 0600 file for `pool_sampler` using the writer's database host, port and path. Stop the first task and its observers as in [supervisor step 4](supervisor.md#4-observe-and-stop). Wait for supervisor exit zero and observer shutdown. Set the same fresh unused `TASK` path in both terminals and use the same unpacked release. Start the replacement in the first terminal. Keep all other inputs stable. The launcher reapplies the sampler grant before starting services.

```sh
python3 -IBS managed/installed.py start --engine "$ENGINE" --limits "$LIMITS" \
  --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME" --origin "$ORIGIN" --sampling-inputs
```

6. **Verify from the second terminal.** Set `TASK` there to the new task path too. Wait for a higher ready generation. Capture starts at second 1 of each UTC minute. Allow time for the transaction to commit, then check again if necessary. Compare two regular timestamps after readiness, a minute apart. Watch evaluates at second 15. It can remain unhealthy during startup and before it sees a successful capture. Readiness alone proves nothing about sampling. Service logs are disabled.

```sh
node commands/sampling-status.mjs "$TASK"
```

Off, absent, unavailable and recorded results all exit 0. An invalid invocation exits 2 and an unverifiable task exits 1. Read the result text. Only `Sampling recorded` with a recent age in milliseconds confirms a regular capture. A recorded row does not imply a connected account or usable quota. Neither the status command nor the draft check identifies held accounts. For an interrupted renewal use the held-slot query in `guides/team.md`. `Sampling unavailable` means the sampler recorded a failed minute. `Sampling absent` means no recent regular reading since readiness. Check the declaration dates and contents, login and grants, proxy observations and clock synchronization. For a gap, [check the writer snapshot](README.md#read-the-writer-with-service-logs-off) for sampler startup, restarts, timeouts and the last capture result. A stopped sampler is eligible for replacement after 15 seconds while the owner remains fresh. Check Watch health separately in `watch-observer` at `/health/watch.json`. Never replay a write. Watch drops stale readings at 120 seconds. A failed status command cannot establish the state. Check the current task path, private files and live lease.

**Renew an unchanged plan** before expiry. In the second terminal use the active project's name and repeat the draft check, write and review with fresh dates. Preserve the previous reviewed declaration privately. Replace each copy by a rename within its directory. Run as the host administrator. Choose unused temporary names. Never edit either file in place.

```sh
umask 077
previous=$(mktemp "$INPUTS/previous.XXXXXXXX")
cp "$INPUTS/expected-inventory.json" "$previous"
pending=$(mktemp "$TASK/inventory/pending.XXXXXXXX")
cp "$INPUTS/draft.json" "$pending"
chmod 600 "$pending"
chown 10002 "$pending"
mv -T "$INPUTS/draft.json" "$INPUTS/expected-inventory.json"
mv -T "$pending" "$TASK/inventory/expected.json"
```

Each rename is atomic on its own. If interrupted between them, reconcile the two copies before replacement. Use the retained declaration only if it still matches the plan and is still valid. Check two new regular readings.

**Add an account** by preparing a separate private input directory while the old task keeps sampling. Provision the new vault grants and update the new `accounts.json` and egress hosts. Both services pin accounts at startup. Never install an expanded declaration in the old task. For a known subscription plan, confirm the new account is already signed in outside this release. Copy the reviewed declaration into the new inputs as `expected-inventory.json` (administrator-owned, mode 0600). Check the validity interval. Append one entry to `accounts` with the exact `account` and `provider`, `service` and `inactive` both false, `bucket`, `shared` and a `models` list of objects with `model` and `restricted` (true for a non-null restriction). State the exact set of limits as follows. Confirm it independently. Do not guess missing windows.

| Account | With a five-hour limit | Without a five-hour limit |
| --- | --- | --- |
| Claude | `"claudeWindows": ["five_hour", "seven_day"]` plus every other reported limit | `"claudeWindows": ["seven_day"]` plus every other reported limit |
| Codex | Nothing. An absent `codexWindows` means exactly both limits | `"codexWindows": ["secondary"]` |

`secondary` is the Codex week, wherever the provider lists it. The draft writes these fields from what the proxy observed. For a plan without a five-hour limit, verify that the provider’s usage page has no session row. A missing reset time on a visible session does not qualify. A changed set of windows stops sampling until someone reviews it and the declaration matches. A release from before `codexWindows` refuses a declaration that contains it. A replacement proxy cannot recover an earlier session zero from a weekly balance alone, so requests may reach the provider and receive a 429 before Gateway pauses that account. If the provider names no waiting time, the pause lasts a minute and this can repeat until the session resets.

If Claude reports a separate Fable week, include `seven_day_fable` once in that account’s `claudeWindows`, whether reported directly or as a Fable row in `weekly_scoped`. Recount distinct windows and replace the reviewed inventory when membership changes. An old declaration that omits a reported window makes sampling unavailable.

Some Claude seats have no weekly limit for all models, only weeks for single ones. **Declare `seven_day` for such a seat all the same,** as the draft does: `"claudeWindows": ["five_hour", "seven_day", "seven_day_fable"]`. The missing week is accepted only while the proxy finds it proven in the reading, and `withoutWeek` in the operator report then names the account. The declaration also stays right if the seat gets a week, and a release from before these seats can read it. That release leaves the seat without a reading and records all others.

Keep the old task and its inputs unchanged until the new set is reviewed. Stop as in step 5, start the replacement with the new inputs, a fresh task and `--sampling-inputs`, and verify two captures. An unreadable new subscription can remain unknown while fresh peers retain their readings. Redraft and confirm after a fresh observation. If the new plan cannot be verified in advance, leave the current task unchanged until a scheduled bootstrap window and repeat steps 2–6 with fresh task paths. Changing pinned accounts requires a replacement and a minute can be missed.

### After an automatic replacement

Follow the [supervisor's restart rules](supervisor.md#automatic-replacement-after-a-serving-fault). Keep the original task path and observer project for the lifetime of the foreground supervisor. Use the new printed project name for container checks. For sampling status and inventory changes, set `TASK` to the active sibling, the original path followed by `.restart-N` with the current `launchOrdinal` in place of `N`. Confirm the new generation and two new captures. The original readers stay on their original mounts. If the reviewed inventory and the active copy differ, the supervisor stops for reconciliation.

## 5. Rehearse replacement and rollback

Watch reads earlier captures without a Fable week. Older Watch builds reject captures containing `seven_day_fable` as invalid history, so keep a compatible reader when rolling back.

Keep traffic closed. Send TERM to the foreground supervisor, expect exit zero, verify the old containers and Watch deliveries have ended and retire the old observers and disposable task files. After a forced stop follow the supervisor's failure procedure and wait for lease expiry. Never delete a lease. Repeat step 4 with fresh task storage. Require a higher generation, current health files and functioning alarms. Record both generations.

Upgrade a managed pool as a matched set. If it publishes a port, [check the Docker version](#check-docker-before-publishing-a-port) while the old pool still runs. Stop and verify the old project first. There is no rolling upgrade order for Gateway and Watch. From the newly verified release run the following instead of `start`, using the previous installed archive and its independently approved SHA-256 from step 2. The administrator must identify the actual predecessor. Keep the archive immutable. Keep the same sampling option as the previous start, shown here with minute sampling enabled.

```sh
python3 -IBS managed/installed.py upgrade --previous-archive "$PREVIOUS_ARCHIVE" \
  --previous-sha256 "$PREVIOUS_SHA256" --engine "$ENGINE" --limits "$LIMITS" \
  --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME" --origin "$ORIGIN" --sampling-inputs
```

Only an upgrade from a verified manifest without `engineTracePolicy` may convert an existing valid legacy entry. The installer records its intent before changing the three trace switches under the host lock. It preserves other settings and records `trace_policy_migrated` when it writes. An upgrade from a declaring predecessor requires the policy already in place. Never pass an older archive to repair drift. Subsequent starts use `start`. Rollback leaves the entry in place. The earlier engine honors it but an older launcher without the declaration does not enforce it. Verify the retained policy and disabled archive independently before allowing traffic.

Before rollback, check that the previous readers understand stored captures, Health levels, forecast flags and reasons, and pending notifications. If any are incompatible or unknown, stay stopped. For a compatible rollback with sampling already enabled, retain `--sampling-inputs` and verify two new regular captures on the replacement task. Skip the snapshot-only bootstrap.

Stop every service of the newer release before the previous one starts, and never run the two at once: a writer from before this release does not wait for a booking of a newer service that is still under way when the lease has run out. After a forced stop PostgreSQL can keep such a session for a while. This query, run in the pool’s database, must list nothing before the previous release starts:

```sql
SELECT pid, usename, application_name, state, xact_start
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid()
  AND usename IN ('pool_writer', 'pool_access', 'pool_watch', 'pool_ledger', 'pool_sampler', 'pool_tools');
```

These are all logins the services use. `pool_owner` is missing because only the setup signs in with it. If a session stays although every service is stopped, whoever runs the database can end it with `pg_terminate_backend(pid)`. What it had not committed is undone. That only asks the session to end, so run the query again.

Also confirm the previous release can read the current schema, grants, vault and reporting calendar. If uncertain, stay stopped and reconcile offline. Verify and unpack its retained archive from step 2, pull its pinned images and repeat step 4 using the same durable stores, stable keys and another new task directory. Require a still higher generation and repeat the alarm and stop checks. A binary rollback never rolls back data. Do not run an old migration against newer data or restore a snapshot to change binaries. There is no earlier installed release to roll back to: the first release installed is the compatibility baseline. From it on, a stored format the previous release cannot read ships its reader one release before its writer. The proxy already reads any vault record tagged `pool-v<n>.<kind>.` that it does not know as one slot out of service, so a later format never takes the whole pool's readiness down. After any rollback, never reconcile by hand a journal row whose `phase` is `disconnecting` or whose `disconnect_actor` is set: that disconnect may not have cleared the credential from the vault. Roll forward and repeat the disconnect. Other uncertain changes are reconciled as before.

The pre-v2 verifier still checks restore cutoffs on v2 captures. A pre-v2 Watch reading those captures cannot refresh its heartbeat or serve status, forecasts or gauges. Keep traffic closed until you roll forward to a v2 reader.

There is no earlier installed release. Starting with the first installation, rollback between releases that both maintain the enrollment checksum keeps verified history intact.

The portable tests check staging, refusal, archive selection and the supervisor with substitutes. Linux peer CI also renders the generated Compose layout. These checks cannot establish that real ARM64 images start, the external alarms work, a real rollback succeeds, or the ordinary Gateway can hand over traffic. Verify those conditions independently before use.

## 6. Recover unverified enrollment history

If Usage is unavailable, check the reporting clock and Access history. A store or capture from before enrollment checksums, damaged history or a defect can leave counts unverifiable. Check any restore against independent signed evidence first. Resolve the cause and confirm the current directory is complete and trustworthy before starting a new baseline. Never restore an older directory just to recover usage. That can undo revocations.

This command gives up Usage history before the new baseline. It does not repair old counts, change keys or affect revocations. It never runs at startup.

Use the current release verified in step 2. Keep the current Access running with its active writer lease. The command locks the directory just like a membership change. Wait until you can reach the trusted Gateway's administrator sign-in. The default start command in step 4 leaves Gateway stopped.

On one trusted host you need the current Pools CLI, a local browser, the verified release and the same private `access.json` as Access, including the `pool_access` database login. Use absolute physical paths under trusted directories, owned by the operator. A headless host cannot use remote or device sign-in for this command. Use a suitable provisioning host instead. Set `POOL_NAME` to the original pool name and `ORIGIN` to the Gateway's HTTPS origin.

```sh
POOL_NAME="$POOL_NAME" ACCESS_CONFIG_FILE="$DB_FILES/access.json" \
  pools admin rebaseline-enrollment "$RELEASE" --url "$ORIGIN"
```

Sign in as an administrator. The CLI passes the session to the local setup command over a pipe and requests logout afterward. No session file is needed. Success records fresh team counts, the cutoff and the administrator in one transaction. Check `access_audit` for `enrollment.rebaseline`. Only full local days starting at or after the cutoff can show figures. Earlier days, including a partial day, show no data.

An already verified store refuses without changing tracking. If the result or logout is uncertain, check the private audit and Usage before taking further action. If the command refuses, check the pool name, the active generation, the database clock and the administrator's current team and permissions.
