# Private gateway task

This legacy Linux ARM64 example runs Gateway as the pool writer. The [managed layout](managed/README.md) uses `pools` instead. This example packages an iii gateway and a CLIProxyAPI executor as two essential containers. It requires compatible builds of both programs and a private PostgreSQL writer. The CloudFormation template creates a task definition, a service and five alarms. It assumes an existing private network, target group, execution and task roles, encrypted bootstrap storage, log group and alarm topic. The offline checks need none of those resources.

## What runs

- The supervisor starts a frozen iii Compose project and the gateway in the engine container. The proxy starts under a Linux syscall filter. They share two task-local volumes, one writable in each direction. Both run as uid 10001 with separate process namespaces and no capabilities. The proxy sees one Unix socket directory read-only and owns only its listener directory.
- Each new task gets a new random owner id and a new proxy authentication key. The supervisor copies the trusted inventory once for both processes before publishing the key. It rejects duplicate fields, unexpected providers and a host list that differs from the active profiles. Never reuse task volumes.
- Keep the engine on loopback. The task exposes only the gateway port. Use a private IP target group checking `GET /readyz`, an internal TLS listener and a security group admitting only that listener. Supply private subnets in two zones. Check client authentication independently of the network. The gateway must reject traffic itself even if a load balancer routes to an unhealthy target.
- Container health uses `/livez` for the gateway and the proxy's `check` command. Health does not establish readiness. The gateway must check its generation, restore durable state, verify the active grants and matching inventory, reconcile interrupted reservations and check the verified exit before admitting work. Missing state closes admission. Never replay a potentially billed request on replacement.
- Deployment stops the old task first. ECS reverses the startup dependency at shutdown. The gateway is configured to drain for up to 90 seconds once it starts draining. Even a shorter stream can be interrupted. Configure the target's deregistration delay and idle timeout explicitly. Measure downtime and stream interruption before relying on a recovery time.
- The engine container has 120 seconds to stop. The first handled shutdown signal or start of cleanup starts a shared 119-second budget for child waits. The supervisor gives the gateway up to 96 seconds to stop gracefully and reserves the last 8 seconds for Compose. On timeout it attempts to kill the child and waits only within that child's remaining budget. A forced stop can leave the child's exit unconfirmed. A slow check, blocked output or delayed signal can still exhaust the container timeout. No minimum drain time is guaranteed.
- Both children should handle SIGTERM and exit zero. The supervisor reports failure for an unexpected exit during monitoring, a nonzero child status or a forced stop. A zero supervisor exit cannot confirm that a stream finished. Check the request outcome separately.
- The supervisor sends only readiness, the two capacity monitor flags, usage retention and audit delivery health to stdout as CloudWatch embedded metrics. Both monitor metrics fall to zero if the heartbeat is missing, malformed, dated in the future or older than two minutes. Missing metrics alarm independently of the task. Use a unique service name as the dimension. A minimum of zero during startup can also trigger an alarm.

## Build inputs

### Build the proxy image

On a Linux ARM64 builder, compile the executor in its pinned Go module with `CGO_ENABLED=0 go build -mod=readonly -tags timetzdata -trimpath -o /tmp/pool-proxy .`. The embedded timezone database covers daily windows through daylight saving changes. Copy that binary, `CLIProxyAPI-LICENSE`, `start-proxy.sh`, `Proxy.Dockerfile` and the static launcher built with `cc -O2 -static -o restrict restrict.c` into a clean directory.

Review the applicable dependency notices for those binaries and save them in that directory as one nonempty regular file named `DEPENDENCY-NOTICES.txt`. Keep symlinks out of the build context. Run the following BuildKit command from that directory.

```sh
docker build --target with-notices -f Proxy.Dockerfile .
```

The image keeps `/licenses/CLIProxyAPI-LICENSE` and adds `/licenses/DEPENDENCY-NOTICES.txt` with mode `0444`. The build checks that the document exists and is nonempty. It cannot establish that the notices are complete or that distribution is permitted.

With BuildKit, the default `docker build -f Proxy.Dockerfile .` skips the `with-notices` stage and still accepts the original five files. It omits the dependency notices even if the file is present. Supply applicable dependency notices separately with that image.

### Assemble the engine image locally

The gateway entry point in this repository serves personal traffic and refuses team mode. For this example, supply a team gateway that initializes Watch history, schedules quota captures, runs the audit monitor and reports usage after committed flushes. Packaging the workers alone does not start those jobs.

Use a clean Linux ARM64 checkout with compatible team builds of the five application workers and a secrets backend. Set `SECRETS_BACKEND` to the package name of a trusted, self-contained Node worker implementing the [stock worker backend contract](https://github.com/iii-hq/workers/tree/main/secrets#worker-backends). It must authenticate independently of the vault, accept only the secrets worker as caller and keep values and references out of telemetry. Provide its bootstrap through a protected file on the engine mount or a workload identity supported by the worker. Never put credentials in the image or Compose environment. Events must support signed administrative records in both live ingestion and catch-up. The gateway must sign deliveries and check that the index accepted them. The gateway must support private team mode and verify Access on its exact listener. Watch and Ledger must wait for their own generation and tables before starting scheduled work. Ledger must honor offline pricing. Use a trusted build of the Tailscale worker described below. Set `III` to the iii 0.28.0 executable and `TAILSCALE_WORKER` to the worker executable. Set `TAILSCALE_SHA256` to the lowercase SHA-256 from a trusted build of the pinned worker commit for the target platform. Set `RUNTIME` to a digest-pinned Linux ARM64 image with a shell, Node 26.15.0, Python 3, CA certificates, the Tailscale CLI and tailscaled. From the repository root run

```sh
set -eu
for name in gateway access ledger watch events "$SECRETS_BACKEND"; do
  pnpm pack-worker "$name"
done
dir=$(mktemp -d)
python3 -B examples/pool-runtime/assemble.py workers "$TAILSCALE_WORKER" "$III" "$dir/base" --tailscale-sha256 "$TAILSCALE_SHA256" --secrets-backend "$SECRETS_BACKEND" --watch-alias
docker build -f "$dir/base/Base.Dockerfile" --build-arg RUNTIME="$RUNTIME" -t pool-base:local "$dir/base"
mkdir "$dir/engine"
cp examples/pool-runtime/Engine.Dockerfile examples/pool-runtime/supervise.py "$dir/engine/"
docker build -f "$dir/engine/Engine.Dockerfile" --build-arg BASE=pool-base:local -t pool-engine:local "$dir/engine"
```

Use a fresh output path outside the checkout. The assembler checks the iii binary against the repository pin and the worker against the supplied digest, stages only named bundle files and checks for the expected configuration names. Those checks catch stale builds but cannot authenticate a worker or prove its behavior. Verify the inputs separately. By default, Compose downloads the locked stock binaries into an empty home under the output. The image build repeats the frozen check without networking as uid 10001. A cache built on macOS works for a local check only. Supply images by digest when running the task.

The supervisor starts one gateway outside Compose. Its launcher requires team mode and `ws://127.0.0.1:39869`. Set `SecretsBackend` to the same worker name used to assemble the image. The launcher checks it against `POOL_SECRETS_BACKEND`. Compose starts cron, state, secrets, the selected backend, Tailscale, Events, the Access launcher, Watch and Ledger. The supervisor waits for the proxy socket and both vault workers to register before launching the gateway.

`supervise.py` writes a fresh task owner ID but does not acquire the database lease. The pool must have an active lease for that owner before the gateway returns HTTP 200 from `/livez`. The Access launcher (`wait.py`) checks a two-minute deadline before each probe and starts Access only after that response. Keep liveness independent of Access. Readiness and admission must fail when Access is missing or stale. Test both delayed startup and replacement with disposable credentials before use.

The `onepassword` backend needs `dist/core_bg.wasm` beside `dist/index.js`. The assembler accepts only the module shipped in `@1password/sdk-core` 0.5.0 and checks its SHA-256 before staging it read-only. When upgrading the SDK, verify the digest of `nodejs/core_bg.wasm` in the pinned dependency and update the assembler with it. Other backends still supply a self-contained JavaScript bundle.

### Use verified stock packages offline

For the pinned Linux ARM64 GNU release, add `--offline-stock "$ARCHIVES" "$RECEIPTS"` to the assembly command above. Run it on a network-isolated builder. iii 0.28.0 can download packages on a cache miss even with `--frozen` and `--no-update-check`. The option prepares the cache. The builder must enforce network isolation.

Use absolute physical paths to stable, trusted input directories outside the checkout and output. Use regular files without symlinks or hard links. For each of `cron`, `secrets` and `state`, supply both files below, substituting the package name for `NAME`.

- `$ARCHIVES/NAME.tar.gz` is the original compressed artifact matching the `aarch64-unknown-linux-gnu` entry in [worker-compose.lock](worker-compose.lock).
- `$RECEIPTS/NAME/.iii-compose-integrity.json` is the unmodified integrity file saved from a trusted matching iii 0.28.0 Compose installation. Preserve its exact bytes. Never generate a replacement or supply a home directory or live cache.

Authenticate the inputs separately. The assembler checks consistency with the lock and extracted executable, including its mode. A matching receipt cannot establish its origin. The assembler reads only those six stock files, seeds a fresh home and runs the same frozen build. Missing or mismatched inputs stop assembly before Compose runs. Recheck the cache format, archive layout and lock digest in [offline_stock.py](offline_stock.py) when upgrading.

Use a new private temporary directory for each attempt. On failure the assembler discards its temporary context. After both image builds, remove the temporary directory created by `mktemp` above, including the staged home. Keep the original inputs separate for reuse.

### Check the task parameters offline

Before packing, set `CONSOLE_HOST` and `SECRETS_BACKEND` to the exact strings you plan to pass as `ConsoleHost` and `SecretsBackend`. On the build machine, use Python 3 with PyYAML installed (tested with 6.0 and 6.0.3) and Node 26.15.0 on PATH. From the repository root, run

```sh
python3 -B examples/pool-runtime/check_parameters.py -- "$CONSOLE_HOST" "$SECRETS_BACKEND"
```

Use a lowercase host, optionally with a port, without a scheme or path. Gateway requires the exact HTTPS origin that Node serializes. Use `example.org` in place of `example.org:443`. An explicit nondefault port such as `example.org:8443` works. Padded ports and abbreviated IPv4 addresses can pass the template pattern but change during parsing.

Use the backend package name, starting with a lowercase letter and containing up to 48 lowercase letters, digits or hyphens in total. The assembler reserves `gateway`, `events`, `access`, `ledger`, `watch`, `cron`, `secrets`, `state`, `tailscale`, `configuration` and `engine`.

After assembly, check the same task values against the trusted build before using it

```sh
python3 -B examples/pool-runtime/check_parameters.py --pool "$dir/base/pool" -- "$CONSOLE_HOST" "$SECRETS_BACKEND"
```

A zero exit status confirms the two name checks. With `--pool` the checker also compares the backend declarations in Compose and the generated launcher without executing them. The task does not run this check. Verify DNS, TLS, port reachability, image contents and backend operation separately.

### Optional 1Password settings

For a compatible build using 1Password and private Watch history, use `--secrets-backend onepassword --watch-alias --onepassword-vault example-vault` in the assembly command. Replace the example label with a vault name or ID safe to publish in the image. Use 1–128 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. Other backends reject this option.

Only the `onepassword` stanza gets the `vault` override and `OP_SERVICE_ACCOUNT_TOKEN_FILE=/private/onepassword/bootstrap`. The operator supplies the protected file separately on the read-only engine mount. Follow the [backend file requirements](../../workers/onepassword/README.md#configuration). The assembler never reads or copies that file. All engine workers share the same uid and mount, so the path setting provides no file isolation.

Omitting the option leaves both declarations out of the package. It does not clear an active or saved vault setting. Changing the vault can make existing records inaccessible. Neither staging nor worker registration proves the backend is ready.

### Private Watch history

The assembly command includes `--watch-alias` for Gateway and Watch builds using authenticated quota history. This sets `POOL_WATCH_ALIAS_FILE=/private/watch-alias.key` in the Gateway launcher and Watch environment only. Legacy builds without this feature omit the option. The builder checks for matching configuration and history markers in both bundles. These checks cannot establish their provenance or guarantee compatibility.

The operator must supply the existing pool-specific file on the read-only engine mount. It must be a regular file with one link, owned by uid 10001, mode 0400 or 0600, containing exactly 32 independent random bytes in binary form. Keep it separate from the other keys and stable across replacements and restores of the same pool. Never share it between pools. The builder takes no material and neither provisions nor replaces the file. If it is missing or the history scope differs, stop and reconcile the original file with its matching database before recovery.

### Reporting calendar and interval retention

Omit `--ledger-zone` for UTC, or pass the exact IANA name in the operator's Watch policy, such as `--ledger-zone America/New_York` or `--ledger-zone Asia/Kathmandu`. This assembler passes an explicit `LEDGER_ZONE` only to Gateway and Watch. Ledger reads its own environment and defaults to UTC. For a non-UTC calendar, use a package that also sets `LEDGER_ZONE` on Ledger before serving reports. In the managed layout, set it on Pools and Ledger and match Watch’s `policy.zone`. The supervisor compares the selection with `policy.zone` in the read-only Watch configuration before either worker starts. It rejects a mismatch even for omitted UTC. An older Gateway could also inherit `LEDGER_ZONE` from the task environment. Startup refuses a conflicting inherited value before creating task state. A matching inherited value is redundant. This check does not verify Ledger’s environment.

**Before upgrading any existing installation**, verify the calendar used for previously published usage reports and Watch digests. Check historical task settings and released report boundaries, even if Watch uses UTC today and the old Gateway environment is gone. Ledger groups certified quarters by its own local day. A different zone on the writer alone does not change those totals. A current configuration match cannot establish historical agreement.

If reports consistently used the intended zone, build with that exact name and deploy the matching supervisor together. If calendars differed or the history is uncertain, keep the existing package until the operator reconciles prior releases and establishes a safe dataset boundary. Changing calendars can expose information by subtraction. Never switch policy just to make startup pass. The package does not edit policy or pin a zone in the database. Keep the same calendar through replacement and restore.

Use the pinned Node runtime on the builder and in the image. Use exact named IANA identifiers or links recognized by Node, including single names such as `GMT` and `CET`. A link must match the policy spelling even when it currently resolves to UTC. Raw numeric offsets, unknown abbreviations and nonstandard spellings that an older Watch may have accepted are rejected. A name that currently shares an offset is not a safe substitute. Keep the previous package until the historical calendar and migration have been verified. Use a UTF-8 JSON file with unique keys. A leading byte-order mark and large price lists are supported. The builder and supervisor check the preceding and following 366 days using Node's time-zone data. They reject missing or repeated local midnights and boundaries off Ledger's 15-minute grid. Revalidate before relying on updated time-zone rules or dates beyond that window.

Ledger maintains intervals using elapsed days. The default remains 181 days in every zone. With explicit authorization, `--ledger-interval-days 182` sets `LEDGER_INTERVAL_DAYS` on Ledger alone. This can cover an extra hour across a clock change for two consecutive 90-day periods and retains up to 24 more hours of summaries and rates. Check the required history for the chosen zone. The raw cutoff remains 30 days. Explicit integer limits from 30 through 366 are honored. A shorter limit can leave long reports incomplete.

Match the chosen duration to the independently verified restore `coverage.intervalDays`. A larger setting cannot recover pruned intervals or extend a signed coverage claim. Check the complete history and rate coverage separately before use.

### Optional Ledger catalog refresh

The default build runs retention offline. To build a separate price-refresh variant, add `--ledger-catalog MAPPINGS.json` to the assembly command. Supply `[]` for exact catalog provider names or a list such as `[{"provider":"hosted","catalog":"example"}]` for explicit aliases. Use only public labels. The labels appear in the image, the source file stays outside, and the builder accepts no URL or credential field. Mappings add aliases to a full catalog snapshot. They do not filter providers. Omit the option when rebuilding to restore the original offline package.

Ledger checks for a recent snapshot on startup and every quarter hour. When due, it requests `https://models.dev/api.json`. Before using this option provide a separately restricted HTTPS route for the engine-side worker and insert permission on only the retrieved, hash and rates columns of the Ledger rates table for its maintenance role. The builder supplies neither. Leave inference host lists, the exit route and the executor filter unchanged. Without an approved catalog route, keep the offline package.

A failed refresh leaves the preceding snapshot and reports unavailable. A valid snapshot can omit a model or provider. Its missing rates remain unknown. Changes to mappings take effect on a subsequent successful refresh. Going offline stops future downloads and leaves stored snapshots in use. Reverting the package does not reverse database grants.

### Restore the vault before startup

The project pins secrets 0.2.6. Its worker backend setting applies only to new records. Version 0.2.4 can accept the setting while keeping values locally. A version 2 vault can contain both local and worker-held records. Never use the configured name, a file version or a successful lookup alone as evidence of storage location.

Mount an independently restored, writable directory at `/run/pool/vault` through `VaultAccessPoint` on the engine only. It must be owned by uid 10001 with mode 0700 and contain the matching `vault.json` (0600). Keep its master key in `/private/secrets.key` on the separate read-only engine mount, in the stock key file format. Protect metadata, hints, fingerprints and backend references as secrets. Preserve them across rotations and back them up consistently with the backend. Permit only one writer. Fence any previous task before attaching the directory. A database lease cannot fence a secrets operation already in flight.

The supervisor checks that the private files exist before starting Compose. Use a gateway that checks the master key, calls `secrets::get` with `store: "vault"` for each required record and verifies the exact name, reference, backend worker and sole consumer `gateway` for this legacy task. For managed records, the only consumer is `pools`, including for service keys. Require `pool.<account>` for every slot including inactive activation records, plus `pool-key.<account>` for every active service slot. Test actual resolution and decryption as well. Missing metadata, a local record, a different backend, extra consumers or an unavailable backend must prevent use of the affected credentials. Recheck before use and around rotation. Compare-and-set checks the previous value and caller but cannot atomically assert the complete grant set. Stop concurrent operator changes and reconcile uncertain writes before retrying. Never create replacement credentials or broaden grants during recovery.

Use the [Tailscale egress worker at commit `24de0cd9c6e7009fe26e231137e98700c88358b7`](https://github.com/JustYannicc/workers/tree/24de0cd9c6e7009fe26e231137e98700c88358b7) with its matching CLI and userspace daemon. The [Gateway acceptance test](../../workers/gateway/tests/acceptance/README.md#egress-and-lease-replacement) checks daemon shutdown on SIGTERM with local fixtures. For this task, obtain the worker executable and its expected SHA-256 from a trusted Linux ARM64 build of that commit. The fixture run does not validate a release binary. The pinned commit opens a second connection through the office when Tailscale leaves the first unanswered for a second ([tailscale#22083](https://github.com/tailscale/tailscale/issues/22083)). The provider can then see a connection that closes without a byte.

Configure a named route with ordered exit nodes, failover, active probes, delayed return to the primary, explicit expected addresses and a loopback SOCKS gate. `III_TAILSCALE_LOCK_ROUTES` in `worker-compose.yaml` locks it: the kernel keeps the route's program from connecting past its exit, whatever state its node is in. The pool uses no route without that. Never configure direct fallback. Supply a private `egress.json` with `route`, `port`, an `exits` map from exit name to allowed addresses and exact `hosts`. The bridge preserves the hostname for the worker. Confirm how the exit resolves names. An exit without DNS can cause the daemon to use the host resolver.

## Bootstrap files

The three encrypted access points must have disjoint roots. For both bootstrap roots use read-only mounts, private files owned by the runtime uid and least-privilege filesystem policies. Restrict task role permissions to what the task requires. The engine root supplies `secrets.key`, `access.json`, `gateway.dsn`, `watch.dsn`, `ledger.dsn`, `watch.json`, `tailscale.yaml`, `routing.key`, `accounts.json` and `egress.json`. The proxy root supplies only `vault.key`. Keep both persistent keys independent and stable across restarts. Each is 64 lowercase hex digits. With `--watch-alias`, the engine root also supplies `watch-alias.key` in the separate 32-byte binary format described above. With `--onepassword-vault`, the engine root also supplies [`onepassword/bootstrap`](#optional-1password-settings). Credentials belong in the secrets backend, never the inventory.

| Active profile | Required destinations, TCP 443 only    |
| -------------- | -------------------------------------- |
| codex          | auth.openai.com, chatgpt.com           |
| claude         | platform.claude.com, api.anthropic.com |
| gemini-api     | generativelanguage.googleapis.com      |

Enable only explicitly authorized profiles. The paid service profile requires a separate grant and administrator enrollment. Never use it as a fallback. The optional `inactive` field defaults to false. Only an operator may set `inactive: true` on a `service: true` Gemini API slot. Keep its full accounting metadata, stable slot and project labels and limits in the inventory. For example, when retiring the only such slot next to an active Codex slot, retain both records and list only the two Codex hosts. Retain the opaque activation record for invalidation. No service key grant, capacity, provider traffic or sign-in belongs to that inactive slot. Keep outstanding and settled charges until their windows close. Reactivation needs the grant and fresh approval. Missing active grants must never cause implicit retirement. This example requires at least one active profile.

## Worker configuration

Use owner-only files (0400 or 0600). Supply four PostgreSQL logins on the same writer. Each DSN file contains a connection URL. Access reads its own URL from `access.json`. Require verified TLS outside a loopback test. Compose receives the pool name. Access, Watch and Ledger use the same task owner file as the gateway. All engine workers share a uid and can read the same mounts. Separate database roles limit the queries each connection can run. They cannot isolate compromised workers from one another.

- Use `tailscale.yaml` to seed the worker's trusted route configuration. Keep its node guard required and its routes locked, as `worker-compose.yaml` has them.
- Watch reads `/private/watch.json` and `/private/watch.dsn`. It writes the heartbeat to `/run/pool/state/watch.json`. Only `checkedAt` in Unix milliseconds and the booleans `healthy` and `deliveryFailed` inform the alarms. For an offline test use `{"delivery":null,"policy":{"annualLimit":null,"otherMonthlyUsd":0,"prices":[],"weekStartsOn":1,"zone":"UTC"}}`. No delivery worker is included.
- Ledger uses `/private/ledger.dsn` for maintenance. `LEDGER_PRICING=offline` disables remote price updates. Retention remains enabled. Gateway ingestion and forced recovery use the gateway connection.

### Watch heartbeat and delivery

The gateway must initialize Watch history before monitoring starts and capture inventory in a generation-checked transaction every minute. Watch evaluates those captures at second 15 of each minute and skips overlapping checks. When a check finds inventory missing or at least two minutes old, Watch writes an unhealthy heartbeat. The supervisor then reports `Capacity=0`.

The supervisor accepts a heartbeat up to and including two minutes old. An older heartbeat makes both `Capacity` and `Delivery` zero.

With `delivery` set to `null`, Watch records incident events and sends no notifications. `Delivery=1` means the supervisor read a current heartbeat and Watch found no unsent event with a recorded failure at the time of the check. Events can remain pending without a delivery attempt. This metric cannot confirm receipt. `AuditDelivery` covers administrative events separately.

### Operational readiness history

The supervisor shares local `/readyz` results with Watch and waits ten seconds after each reporting cycle. On shutdown it skips remaining monitoring steps, so the last result may never reach Watch or the metric log. Only HTTP 200 succeeds. A timeout or connection failure counts as a failed check. A minute without a recorded probe is missing. These observations measure gateway readiness at the time of each check. They cannot establish continuous uptime or provider availability.

`POOL_AVAILABILITY_FILE` points Watch to `/run/pool/state/availability.json`, separate from the other health files. The supervisor atomically replaces this 0600 file with the task owner, the completion time in Unix milliseconds and the observed UTC minutes for the current minute and the preceding two. A failure takes precedence over any successes in the same minute. The supervisor skips clock reversals and never fills gaps. Failed file writes leave the gateway running and the next publication can still include recent observations.

Watch must verify the owner and current lease, reject future samples and samples older than 90 seconds, and merge late failures without storing the owner in history. Keep `watch_availability` private to operations. Do not grant the gateway reporting role access to this history. Even a view without the generation can reveal task replacement or changes in restricted account balances through probe results and freshness.

A completed UTC hour needs 60 distinct closed minutes for full coverage. Missing or unclosed minutes leave the hour unknown, including when a replacement loses the last sample. Keep observed failures visible even when coverage is incomplete. Current feed freshness is separate from historical coverage.

### Usage retention

The gateway must call one usage reporter per generation, serially after each committed usage flush. The reporter writes `checkedAt` (Unix milliseconds) and `expiredPending` to `POOL_USAGE_HEALTH` at `/run/pool/state/usage.json`. It tries to publish the first known reading. Subsequent updates use the first known reading whose `checkedAt` is at least 30 seconds after the last published timestamp. A clock reading earlier than that timestamp also triggers an update. If no flush commits or the reading is unknown, the timestamp stays unchanged.

When the reporter first detects that undelivered usage expired in a committed flush, it tries to publish the loss immediately. It retries on each known reading until the write succeeds, even within those 30 seconds. `expiredPending` stays true for that generation. `UsageRetention` is one only for a current, well-formed 0600 sample explicitly reporting false. An unreadable, missing, future or more than 90-second-old sample reports zero. Missing metrics also alarm. Readiness and audit delivery are independent.

Investigate a zero against private delivery receipts and coverage intervals. Keep the incident open across replacement. A fresh generation starts a new observation period and cannot certify prior coverage. An expired entry may represent a billable attempt. Do not replay it to reconstruct usage.

### Administrative event search

Compose runs Events with `EVENTS_MODE=admin-only`. Keep this mode enabled. The general recorder stores wide events from unrelated calls. The supervisor prepares a fresh directory at `/run/pool/state/events` and an independent 32-byte random key at `/run/pool/state/admin.key` before starting either process. Only the gateway and Events receive `EVENTS_ADMIN_KEY_FILE`. The proxy cannot mount the key or the index. The shared engine uid makes every engine worker part of the trust boundary.

In the managed layout, [Pools starts audit delivery and monitoring](../../workers/gateway/TEAM.md#administrative-delivery) after lease recovery. Set `POOL_AUDIT_HEALTH` on Pools to a private file for this generation. In this legacy task, the supplied gateway must check the administrative outbox immediately on startup. It writes only `checkedAt` (Unix milliseconds) and `healthy` to `POOL_AUDIT_HEALTH` at `/run/pool/state/audit.json`. After each check and publication attempt, the monitor waits 30 seconds before starting the next check. Slow checks can therefore put more than 30 seconds between updates.

The supervisor reads this atomic, owner-only (0600) file separately from Watch. It reports `AuditDelivery` as zero for an unhealthy, missing, unreadable, malformed, future or more than 90-second-old sample. Missing metrics also alarm. An overdue projection does not change gateway readiness. Raw child logs stay suppressed.

A producer records the operation and outcome in the same PostgreSQL transaction as the authoritative change and its private audit. The supplied gateway must deliver signed records in the background. Search exposes the operation, outcome, delivery identifier and time under the action `administration`. Keep the engine and the index private. Anyone who can reach the worker port can call `events::search`.

The SQLite file `admin-events.sqlite` and its write-ahead log stay on this task's local state volume. Never share them between tasks. A worker restart within the same task can reuse the index. A replacement task starts empty with a new signing key. Pending PostgreSQL deliveries can populate that index. Already acknowledged records can disappear from search on replacement or as the index ages out. Consult the private PostgreSQL audit for history. An absent search result says nothing about whether a change took effect.

### PostgreSQL ownership

Prepare and test the schema separately. Keep database and schema ownership with a trusted administrator. Revoke public schema creation and temporary table creation. Gateway, Access and Watch run startup DDL even with existing tables. Give each creation rights only in its own first schema. Keep other workers' writable schemas out of its search path. Ledger maintenance needs no creation rights.

Place an administrator-owned `pool_leases` relation first on each path before granting creation rights. Use the table for Gateway and simple views of that table for the other roles. PostgreSQL requires an update privilege for `FOR SHARE`. One option is a constant generated column on the table, with update permission on just that column of each view. Deny changes to the pool, owner, generation and expiry, and deny insertion and deletion through these views. Verify relation identity, ownership and row locks on every connection after a restart.

Preprovision one administrator-owned `events_admin_outbox` for the pool. Before granting schema creation rights, install a simple administrator-owned view of this table named `events_admin_outbox` in the first schema of both Access and Gateway. Without those views, the two workers can create separate outboxes. Grant producers insert rights on just `operation` and `outcome`. The gateway also needs to select rows, update only the retry fields (`attempts` and `retry_at`) and delete confirmed deliveries. Deny updates to the delivery identifier, timestamp, operation and outcome. Verify the outbox schema and its due-time index against the producer version before startup. Events needs no database login.

Expose only the reporting columns of enrollment, intervals, policy and incidents to their readers. Watch needs to read and expire gateway readings. Ledger maintenance needs to delete expired rows and read their time columns. Keep directory contents, detailed incidents and unaggregated attempts private. Verify report reads and denied writes under each login. This example installs no roles, views, grants or database migrations.

## Local checks and limits

Run `python3 -B -m unittest` with PyYAML and `cfn-lint task.yaml`. Run `PROXY=/tmp/pool-proxy ./check-isolation.sh` with Docker and a static C toolchain. To exercise the executor tests under the same filter, also set `PROXY_TEST_BINARY` to the Linux binary produced in the executor module by `CGO_ENABLED=0 go test -tags timetzdata -mod=readonly -trimpath -c -o /tmp/executor.test .`. The control must open IP sockets before the filter. The same test must then fail to open TCP or UDP sockets on both IP families, retain Unix streams and pass the executor's private health check.

The filter must run at process entry and on every health check. It refuses unsupported architectures, inherited network descriptors, IP sockets, descriptor imports and io_uring. Keep ECS Exec disabled and never add privileged siblings or untrusted Unix listeners. A task security group cannot distinguish the two containers. Local tests cannot prove Fargate kernel support, mount ownership, resolver behavior, real exit addresses, availability during a zone failure, or alarm delivery. Exercise these separately in a disposable environment before trusting this boundary.
