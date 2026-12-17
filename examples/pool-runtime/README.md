# Private gateway task

This optional Linux ARM64 example packages an iii gateway and a CLIProxyAPI executor as two essential containers. It requires compatible builds of both programs and a private PostgreSQL writer. The CloudFormation template creates a task definition, a service and three alarms. It assumes an existing private network, target group, execution and task roles, encrypted bootstrap storage, log group and alarm topic. The offline checks need none of those resources.

## What runs

- The supervisor starts a frozen iii Compose project and the gateway in the engine container. The proxy starts under a Linux syscall filter. They share two task-local volumes, one writable in each direction. Both run as uid 10001 with separate process namespaces and no capabilities. The proxy sees one Unix socket directory read-only and owns only its listener directory.
- Each new task gets a new random owner id and a new proxy authentication key. The supervisor copies the trusted inventory once for both processes before publishing the key. It rejects duplicate fields, unexpected providers and a host list that differs from the active profiles. Never reuse task volumes.
- Keep the engine on loopback. The task exposes only the gateway port. Use a private IP target group checking `GET /readyz`, an internal TLS listener and a security group admitting only that listener. Supply private subnets in two zones. Check client authentication independently of the network. The gateway must reject traffic itself even if a load balancer routes to an unhealthy target.
- Container health uses `/livez` for the gateway and the proxy's `check` command. Health does not establish readiness. The gateway must check its generation, restore durable state, verify the active grants and matching inventory, reconcile interrupted reservations and check the verified exit before admitting work. Missing state closes admission. Never replay a potentially billed request on replacement.
- Deployment stops the old task first. ECS reverses the startup dependency at shutdown. The gateway has 90 seconds to drain on SIGTERM before the supervisor stops Compose. Longer streams may be interrupted. Configure the target's deregistration delay and idle timeout explicitly. Measure downtime and stream interruption before relying on a recovery time.
- The supervisor sends only readiness and the two capacity monitor flags to stdout as CloudWatch embedded metrics. Both monitor metrics fall to zero if the heartbeat is missing, malformed, dated in the future or older than two minutes. Missing metrics alarm independently of the task. Use a unique service name as the dimension. A minimum of zero during startup can also trigger an alarm.

## Build inputs

Build the proxy in a clean directory with the executor's license and applicable dependency notices. On a Linux ARM64 builder, compile the executor in its pinned Go module with `CGO_ENABLED=0 go build -mod=readonly -tags timetzdata -trimpath -o /tmp/pool-proxy .`. The embedded timezone database covers daily windows through daylight saving changes. Copy that binary, `CLIProxyAPI-LICENSE`, `start-proxy.sh`, `Proxy.Dockerfile` and the static launcher built with `cc -O2 -static -o restrict restrict.c` into the clean context. Build with `docker build -f Proxy.Dockerfile .`.

For `Engine.Dockerfile`, supply a digest-pinned `BASE` image with Python 3, iii 0.28.0, the private team gateway executable at `/opt/pool/gateway` and a writable project at `/opt/pool/project` with `worker-compose.yaml`, `worker-compose.lock` and the dependencies cached for uid 10001. Build the lock using `iii compose build` and verify it with `iii compose build --frozen`. Use a clean build context containing `supervise.py` and the Dockerfile. Supply both resulting images by digest.

The project owns its engine on `ws://127.0.0.1:39869`. It must not start a second gateway. Include only trusted workers. Provide access, ledger, capacity monitoring and their dependencies with per-worker database roles. Start generation-dependent jobs only after this task owns the lease. Configure the monitor to write `POOL_WATCH_HEALTH` atomically with `checkedAt` in Unix milliseconds and the booleans `healthy` and `deliveryFailed`. Restore the secrets worker's encrypted metadata, master key and backend access separately from the task volumes. Neither image contains a key. Keep database and Compose diagnostics private.

Use the Tailscale egress worker at commit `716691d8f7a966fe140aadd8c80de15296ece3be` with its matching CLI and userspace daemon. Configure a named route with ordered exit nodes, failover, active probes, delayed return to the primary, explicit expected addresses and a loopback SOCKS gate. Never configure direct fallback. Supply a private `egress.json` with `route`, `port`, an `exits` map from exit name to allowed addresses and exact `hosts`. The bridge preserves the hostname for the worker. Confirm how the exit resolves names. An exit without DNS can cause the daemon to use the host resolver.

## Bootstrap files

The two encrypted access points must have disjoint roots. Use read-only mounts, private files owned by the runtime uid and least-privilege filesystem policies. Restrict task role permissions to what the task requires. The engine root supplies `access.json`, `gateway.dsn`, `routing.key`, `accounts.json` and `egress.json`. The proxy root supplies only `vault.key`. Keep both persistent keys independent and stable across restarts. Each is 64 lowercase hex digits. Credentials belong in the secrets backend, never the inventory.

| Active profile | Required destinations, TCP 443 only    |
| -------------- | -------------------------------------- |
| codex          | auth.openai.com, chatgpt.com           |
| claude         | platform.claude.com, api.anthropic.com |
| gemini-api     | generativelanguage.googleapis.com      |

Enable only explicitly authorized profiles. The paid service profile requires a separate grant and administrator enrollment. Never use it as a fallback. The optional `inactive` field defaults to false. Only an operator may set `inactive: true` on a `service: true` Gemini API slot. Keep its full accounting metadata, stable slot and project labels and limits in the inventory. For example, when retiring the only such slot next to an active Codex slot, retain both records and list only the two Codex hosts. Retain the opaque activation record for invalidation. No service key grant, capacity, provider traffic or sign-in belongs to that inactive slot. Keep outstanding and settled charges until their windows close. Reactivation needs the grant and fresh approval. Missing active grants must never cause implicit retirement. This example requires at least one active profile.

## Local checks and limits

Run `python3 -B test_runtime.py` with PyYAML and `cfn-lint task.yaml`. Run `PROXY=/tmp/pool-proxy ./check-isolation.sh` with Docker and a static C toolchain. To exercise the executor tests under the same filter, also set `PROXY_TEST_BINARY` to the Linux binary produced in the executor module by `CGO_ENABLED=0 go test -tags timetzdata -mod=readonly -trimpath -c -o /tmp/executor.test .`. The control must open IP sockets before the filter. The same test must then fail to open TCP or UDP sockets on both IP families, retain Unix streams and pass the executor's private health check.

The filter must run at process entry and on every health check. It refuses unsupported architectures, inherited network descriptors, IP sockets, descriptor imports and io_uring. Keep ECS Exec disabled and never add privileged siblings or untrusted Unix listeners. A task security group cannot distinguish the two containers. Local tests cannot prove Fargate kernel support, mount ownership, resolver behavior, real exit addresses, availability during a zone failure, or alarm delivery. Exercise these separately in a disposable environment before trusting this boundary.
