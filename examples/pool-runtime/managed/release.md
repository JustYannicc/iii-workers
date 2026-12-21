# Install a managed pool release

The release is one archive with a SHA-256 digest. It contains the host commands, supervisor, guides and seven image references pinned by registry digest. The image layers stay in the registry. Keep the registry objects for every supported release, including the previous one. This procedure starts a private pool through a verified lease generation. **Gateway remains stopped.** Its ordinary bundle includes the dashboard and its tools panel. Handing off model traffic requires a compatible ordinary Gateway and separate proof. Never open admission on the strength of this check.

Use **canonical absolute paths** for every file and directory you supply. Use the real directory names throughout, without symlinks or `..`. Check the physical path with `realpath` on each existing input and on the parent of each new destination. A preflight refusal names the affected role, such as the input directory, task parent, Watch alias, sampler login or expected inventory.

## 1. Prepare the release on a trusted builder

Skip to step 2 if you received an approved archive. Use a clean Linux ARM64 GNU checkout at one reviewed commit with the locked dependencies installed. Use the pinned Node 26.15.0, Python 3.10 or newer, the proxy module's Go toolchain, a static C toolchain and BuildKit with Buildx. Use absolute physical paths without links. Set these inputs before running the commands.

- `RUNTIME` names a reviewed Linux ARM64 GNU image by repository and SHA-256 digest, with a shell, coreutils, Node 26.15.0, Python 3.10 or newer at `/usr/bin/python3`, CA certificates and matching Tailscale CLI and daemon. Use a clean image without inherited startup options, volumes or credentials. Include Python’s standard `ctypes` module for the build check.
- Supply the shared libraries too. The pinned Linux GNU Node binary needs `libatomic.so.1`, `libstdc++.so.6`, `libgcc_s.so.1` and glibc (the loader, libc, libm, libdl and libpthread). On Debian and Ubuntu install `libatomic1 libstdc++6 libgcc-s1 libc6` when preparing the base, before pinning its digest. The pinned engine and stock workers also use glibc and libgcc. Verify `node --version` prints `v26.15.0` in that image and on each host that runs the commands. All seven image builds run the same offline check and report a missing runtime library by name. Correct the base, pin its new digest and stage again.
- `III` is the pinned Linux ARM64 iii 0.28.0 executable. `TAILSCALE_WORKER` and `TAILSCALE_SHA256` are the executable and independently obtained lowercase digest from the [pinned Tailscale worker build](https://github.com/JustYannicc/workers/tree/273bfc052768c9721b105ce431c0c188b3ad20ba). Supply the [three stock archives and original receipts](../README.md#use-verified-stock-packages-offline) in `ARCHIVES` and `RECEIPTS`. No live cache or home directory.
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
  --iii "$III" --tailscale "$TAILSCALE_WORKER" --tailscale-sha256 "$TAILSCALE_SHA256" \
  --archives "$ARCHIVES" --receipts "$RECEIPTS" --proxy "$work/proxy" \
  --backend onepassword --vault "$VAULT_LABEL"
```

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

Stage the files in [supervisor step 2](supervisor.md#2-stage-the-inputs) under `INPUTS`. The archive includes `guides/access.md` for `access.json`, `guides/watch.md` for `watch.json`, `guides/proxy.md` for the authorized slots in `accounts.json` and `guides/pools.md` for pool settings. Use the release commands here when a reference shows checkout paths.

Write `egress.json` as one JSON object. Set `route` to the Tailscale route name, `port` to its integer loopback SOCKS port, `exits` to an object mapping each allowed exit name to an array of its expected public IP addresses and `hosts` to the exact lowercase destination names required by the active providers. Match `expect_addresses` and the route probes in `tailscale.yaml`. Verify the observed exit address differs from the direct address. Never allow direct fallback.

Use the same `POOL_NAME`. Set `TASK` to a fresh path under private administrator-owned tmpfs as in supervisor step 3. Set `ORIGIN` to the canonical HTTPS console origin without a trailing slash. Set `ENGINE` to a separate administrator-owned absolute directory, mode 0700. Use only letters, digits, dots, underscores, dashes and slashes in these paths. Fence any prior engine before attaching its storage.

- Under `ENGINE` supply writable persistent `state`, `vault`, `config` and `data` directories owned by 10001, mode 0700. Restore `vault/vault.json` owned by 10001, mode 0600, with the matching worker-backed records and grants exclusive to Pools. The `data` directory mounts at `/opt/pool/project/data`. Leave the Tailscale state paths at their defaults and preserve both `data/tailscale-egress` and `data/tailscale` with Events, stock state, configuration and vault data through replacements. Prevent concurrent writers independently of the database lease.
- Supply `secrets.key` in the stock master key format, `tailscale.yaml` for the guarded userspace route with loopback SOCKS and no direct fallback, and for 1Password the `bootstrap` token file. These are nonempty regular single-link files directly under `ENGINE`, owned by 10001, mode 0600. They mount read-only. The engine's child workers share the engine UID. Confirm the verified exit and backend records separately.
- Set `LIMITS` to a JSON file with one entry each for `engine`, `proxy`, `pools`, `access`, `watch`, `ledger` and `gateway`. Each value is an object with a numeric `cpus` limit from 0.01 to 1024 cores and a positive integer `memoryMiB`. Size every service from measured peak demand for the route count, including Watch's minute evaluation. Budget for simultaneous peaks, startup and shutdown. There are no default sizes.

```sh
python3 -IBS managed/installed.py start --engine "$ENGINE" --limits "$LIMITS" \
  --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME" --origin "$ORIGIN"
```

Record the project and generation. Readiness does not confirm a quota capture. Verify a regular reading separately when sampling is expected. Expect the engine dependencies first, then proxy liveness, Pools recovery, Access readiness, startup grants, Ledger and Watch, then `Managed pool ready at generation N. Gateway remains stopped.` The foreground supervisor closes readiness on loss. Follow [supervisor step 4](supervisor.md#4-observe-and-stop) from a separate terminal for independent observers, alarms, TERM, deadlines and failure cleanup. Confirm a missing or stale reading and a reported delivery failure reach the alarm destination. Watch reports capacity and delivery separately. The bundle includes the sender. The Slack worker and its destination are external prerequisites for actual posts. Start with `delivery` set to `null` until you have provisioned and checked them as in `guides/watch.md`. A false `deliveryFailed` flag alone does not confirm a post. For minute quota history follow the procedure below.

### Turn on minute sampling

Run the following from the unpacked release. Keep admission closed. Leave both switches off if you do not want snapshots or sampling. Use only one switch at a time.

1. **Prepare the accounts and grants.** For each authorized account put its local slot name, provider, models, restrictions and plan settings in `$INPUTS/accounts.json` following `guides/proxy.md`. Include quota buckets and sharing, and metered limits for service slots. Verify the corresponding vault records and grants before starting. Create the `pool_sampler` login alongside the other PostgreSQL roles in step 3. Owner initialization creates Watch history and grants the sampler its history and lease privileges. Reserve one additional connection. Do not put an owner login on the runtime host.

2. **Start the first generation with snapshots only.** Use this instead of the ordinary start above. It needs neither a declaration nor a sampler URL file. After routing and Access are ready the supervisor runs `grant-sampling` as `pool_writer`, granting the route read and `MAINTAIN` on the policy audit table. Keep the supervisor running.

```sh
python3 -IBS managed/installed.py start --engine "$ENGINE" --limits "$LIMITS" \
  --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME" --origin "$ORIGIN" --snapshot-only
```

Expect `Sampling off: snapshot-only mode` and a ready generation. **Watch reports unhealthy until sampling is on.** This is a false alarm during setup. Watch still expects regular captures and can open a missing-inventory incident. Keep delivery off during first setup. Investigate other alarms separately. The snapshot cannot supply Watch history by itself.

3. **Draft in a second terminal.** Set `PROJECT` to the exact `managed-…` name printed by the running supervisor. Use the same absolute `TASK` and `INPUTS` paths. The writer checks inventory after vault activation and the first successful Ledger pass, then at second 35 of each UTC minute. Allow one complete observation round. The status command should say `Sampling off: snapshot-only mode`. This example requests seven days from now. Use Unix milliseconds and at most 30 days.

```sh
set -eu
umask 077
node commands/sampling-status.mjs "$TASK"
validFrom=$(node -p 'Date.now()')
validUntil=$((validFrom + 7 * 86400000))
python3 -IBS managed/installed.py draft-inventory --project "$PROJECT" \
  --valid-from "$validFrom" --valid-until "$validUntil" --output "$INPUTS/draft.json"
```

The command runs the bundled reader in the running Pools container. It uses that task's pinned accounts, pool name and private proxy snapshot. A failed draft can mean the snapshot is still cold or a subscription has no usable windows. Check the project, account setup and dates, then retry after a successful observation. It never falls back to a live provider call.

4. **Review privately.** The new file is owned by the host administrator, mode 0600 inside the 0700 input directory. The command refuses an existing output. It prints a confirmation and never logs the draft. The file contains the schema, pool name, validity interval, local account and provider identifiers, service and inactive flags, model names and restriction flags, bucket names, sharing, Claude window names and unsupported flags where applicable. It contains no credentials or balances. Compare every entry against the authorized plans, including shared limits and optional Claude windows. Retain unsupported slots. Do not approve a draft just because it matches the proxy.

5. **Enable on a replacement.** Only after review, rename the file as shown. Stage `$INPUTS/sampler.dsn` separately, a private 0600 file for `pool_sampler` using the writer's database host, port and path. Stop the first task and its observers as in [supervisor step 4](supervisor.md#4-observe-and-stop). Confirm shutdown and choose a new unused `TASK` path. Keep all other inputs stable. The launcher reapplies the sampler grant before starting services.

```sh
mv "$INPUTS/draft.json" "$INPUTS/expected-inventory.json"
python3 -IBS managed/installed.py start --engine "$ENGINE" --limits "$LIMITS" \
  --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME" --origin "$ORIGIN" --sampling-inputs
```

6. **Verify from the second terminal.** Set `TASK` there to the new task path too. Wait for the higher ready generation and the next UTC minute at second 1, then run the check. Repeat after the next minute and confirm the capture time advanced. Readiness alone proves nothing about sampling. Service logs are disabled.

```sh
node commands/sampling-status.mjs "$TASK"
```

Only `Sampling recorded` with a recent age in milliseconds confirms a regular capture. This does not guarantee every account has usable quota. `Sampling unavailable` means the sampler recorded a failed minute. `Sampling absent` means no recent regular reading since readiness. Check the declaration dates and contents, login and grants, proxy observations and clock synchronization. A gap alone cannot identify a stall or restart. A stopped sampler is eligible for replacement after 15 seconds while the owner remains fresh. Check Watch health separately in `watch-observer` at `/health/watch.json`. Never replay a write. Watch drops stale readings at 120 seconds. A failed status command cannot establish the state. Check the current task path, private files and live lease.

**When adding an account**, stop the task with admission closed. Provision the new vault record and grant, update `accounts.json` and required egress hosts, then repeat steps 2–6 with fresh task paths and the new project name. A running task still has the old pinned accounts. For a validity renewal with unchanged accounts you can draft from the current sampling task. Review and update the persistent input and the [running copy](supervisor.md#optional-sampler-inputs) before expiry.

## 5. Rehearse replacement and rollback

Keep traffic closed. Stop with TERM, expect exit zero, verify the old containers and Watch deliveries have ended and retire the old observers and disposable task files. After a forced stop follow the supervisor's failure procedure and wait for lease expiry. Never delete a lease. Repeat step 4 with fresh task storage. Require a higher generation, current health files and functioning alarms. Record both generations.

For rollback first confirm the previous release can read the current schema, grants, vault and reporting calendar. If uncertain, stay stopped and reconcile offline. Verify and unpack its retained archive from step 2, pull its pinned images and repeat step 4 using the same durable stores, stable keys and another new task directory. Require a still higher generation and repeat the alarm and stop checks. A binary rollback never rolls back data. Do not run an old migration against newer data or restore a snapshot to change binaries. There is no earlier installed release to roll back to: the first release installed is the compatibility baseline. From it on, a stored format the previous release cannot read ships its reader one release before its writer. The proxy already reads any vault record tagged `pool-v<n>.<kind>.` that it does not know as one slot out of service, so a later format never takes the whole pool's readiness down. After any rollback, never reconcile by hand a journal row whose `phase` is `disconnecting` or whose `disconnect_actor` is set: that disconnect may not have cleared the credential from the vault. Roll forward and repeat the disconnect. Other uncertain changes are reconciled as before.

The pre-v2 verifier still checks restore cutoffs on v2 captures. A pre-v2 Watch reading those captures cannot refresh its heartbeat or serve status, forecasts or gauges. Keep traffic closed until you roll forward to a v2 reader.

There is no earlier installed release. Starting with the first installation, rollback between releases that both maintain the enrollment checksum keeps verified history intact.

The portable tests check staging, refusal, archive selection and the supervisor with substitutes. Linux peer CI also renders the generated Compose layout. These checks cannot establish that real ARM64 images start, the external alarms work, a real rollback succeeds, or the ordinary Gateway can hand over traffic. Verify those conditions independently before use.

## 6. Recover unverified enrollment history

If Usage is unavailable, check the reporting clock and Access history. A store or capture from before enrollment checksums, damaged history or a defect can leave counts unverifiable. Check any restore against independent signed evidence first. Resolve the cause and confirm the current directory is complete and trustworthy before starting a new baseline. Never restore an older directory just to recover usage. That can undo revocations.

This command gives up Usage history before the new baseline. It does not repair old counts, change keys or affect revocations. It never runs at startup.

Use the current release verified in step 2. Keep the current Access running with its active writer lease. The command locks the directory just like a membership change. Wait until you can reach the trusted Gateway's administrator sign-in. Step 4 alone leaves Gateway stopped.

On one trusted host you need the current Pools CLI, a local browser, the verified release and the same private `access.json` as Access, including the `pool_access` database login. Use absolute physical paths under trusted directories, owned by the operator. A headless host cannot use remote or device sign-in for this command. Use a suitable provisioning host instead. Set `POOL_NAME` to the original pool name and `ORIGIN` to the Gateway's HTTPS origin.

```sh
POOL_NAME="$POOL_NAME" ACCESS_CONFIG_FILE="$DB_FILES/access.json" \
  pools admin rebaseline-enrollment "$RELEASE" --url "$ORIGIN"
```

Sign in as an administrator. The CLI passes the session to the local setup command over a pipe and requests logout afterward. No session file is needed. Success records fresh team counts, the cutoff and the administrator in one transaction. Check `access_audit` for `enrollment.rebaseline`. Only full local days starting at or after the cutoff can show figures. Earlier days, including a partial day, show no data.

An already verified store refuses without changing tracking. If the result or logout is uncertain, check the private audit and Usage before taking further action. If the command refuses, check the pool name, the active generation, the database clock and the administrator's current team and permissions.
