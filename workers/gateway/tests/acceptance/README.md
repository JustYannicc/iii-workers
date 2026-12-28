# Gateway acceptance

From the repository root on macOS or Linux, with the workspace installed, Go and the [scratch engine prerequisites](../../../../README.md) available, run

```sh
pnpm exec node workers/gateway/tests/acceptance/personal.ts
```

The command builds CLIProxyAPI v8.1.29 in a temporary directory. Go modules and the pinned iii engine and stock workers may download on first use. The engine command runs with a fresh home, configuration, state and ports. No existing engine or proxy is needed. All model calls go to a synthetic provider on loopback.

A refused key must stop before the provider. A valid call must return the provider's response. Once the first chunk reaches the client, the command stops the proxy. The stream must break, the next call must fail and a new proxy must serve another request. The provider must receive exactly three calls. The command requires all five turn events and spans and checks engine telemetry and process output for the injected text, session and keys.

This exercises personal mode, where the gateway records caller and conversation fingerprints. It checks raw values only. It does not establish privacy or recovery for team mode.

## Personal WebSocket turns

Run `pnpm exec node workers/gateway/tests/acceptance/personal-sockets.ts` from the repository root. This starts a fresh scratch engine, the gateway and a loopback WebSocket peer. It checks response fingerprints, usage and outcomes through reconnects, silent and rejected interrupts, competing HTTP fallback interrupts, repeated stale targets across turns, missing openings, total-only usage, both socket close directions, a client event refusal followed by a successful response, Unicode whitespace and colliding event IDs, marked and native warm-ups, an unsupported control, an automatic successor before a queued create, a subscription limit error followed by close and a refused handshake. It verifies separate preparation and socket error events and checks engine spans for the synthetic key, session ID, response ID, request text, answer text and box label. It requires no proxy installation or account.

## Egress and lease replacement

Run as an unprivileged user on Linux 6.7 or newer with Landlock, with the workspace installed. The pool uses no route without its lock, which other systems don't have. Put PostgreSQL 18's `initdb`, `postgres` and `pg_ctl`, Python 3.8 or newer, Rust with Cargo, `ps`, `lsof` and pnpm on `PATH`. If the pinned engine is not cached yet, its installer also needs `tar` on `PATH`.

Check out the full [Tailscale worker repository](https://github.com/JustYannicc/workers/tree/24de0cd9c6e7009fe26e231137e98700c88358b7) at the linked commit. Cargo references sibling sources, and the runner uses the worker's test fixtures. Set `TAILSCALE_ROOT` to the absolute path of the checkout's `tailscale` directory and `TAILSCALE_BINARY_SHA256` to the expected 64-digit hexadecimal SHA-256 of `target/debug/tailscale` from a trusted build for your platform. The runner checks the binary before starting anything and again immediately before launching the worker. From the root of this repository, run

```sh
cargo build --locked --manifest-path "$TAILSCALE_ROOT/Cargo.toml"
TAILSCALE_ROOT="$TAILSCALE_ROOT" TAILSCALE_BINARY_SHA256="$TAILSCALE_BINARY_SHA256" \
  pnpm exec node workers/gateway/tests/acceptance/egress.ts
```

An earlier worker commit, `716691d8f`, left its daemon running after SIGTERM. Runs on it ended with `The test daemon outlived the worker`. The pinned commit `24de0cd9c` is intended to stop its daemon on shutdown. This acceptance run checks that behavior.

Preflight checks that `lsof` sees a listener held open by the runner and that both startup and shutdown checks handle a timeout. It then runs the generated Python watchdog alone. A Python audit hook checks the order of lease reads, temporary writes, renames and socket binds and rejects direct writes on the normal path. The test compares both listener receipts with the bound sockets. It also checks renewal, expiry, revocation between intent publication and binding, blocked writes, direct-write fallbacks and heartbeat failures. Run just this preflight with `pnpm exec node workers/gateway/tests/acceptance/watchdog-check.ts`.

After the preflight the test starts a new password-protected loopback database, a scratch engine and the Tailscale worker. It checks the hashes of the worker's test CLI and daemon. The route is locked, so the test daemon can open no connection itself. It hands each one to an exit in the runner's own process, which leads to local listeners only. No tailnet or existing database is needed.

The test daemon waits to bind its SOCKS listener until the fixture CLI has written the `Starting` status to stdout. The worker must leave the exit unchanged before a failure and issue `tailscale set` with the exact backup address before the fixture reports the switch. The synthetic provider must see four connections. The gate relays once with the primary selected and twice with the backup selected, including once just before the lease is released. The fourth connection uses a new gate with the replacement lease. The test checks refusal for an unexpected host, port or exit address, loss of both peers and a stale lease held by the same owner. These are checks of the worker and Unix socket gate on loopback. They cannot establish how a deployed network routes traffic.

### Shutdown checks

The runner requests SIGTERM once and requires exit code 0 with no terminating signal. An exit already observed before the stop request, a failed SIGTERM delivery, any other exit status or escalation to SIGKILL after ten seconds fails the worker check. The guard checks the daemon separately even when the worker fails.

The runner replaces a five-second lease in `run.token` every second. Each daemon chooses a random nonce. Every marker names both PID and nonce, so a reused PID leaves the previous instance's files intact. The daemon checks the lease at startup and on each heartbeat, about every 50 ms. It writes the nonce and timestamp to `alive.<pid>.<nonce>`. A missing, unreadable, malformed or expired lease makes it acknowledge revocation in `revoked.<pid>.<nonce>` and exit. A watchdog failure makes it try to write `fault.<pid>.<nonce>` and exit with status 1.

Each listener follows the same sequence.

1. Check the lease. Write the nonce to a temporary file and atomically rename it to `intent.<pid>.<nonce>.<kind>`. If publication fails, report a fault and exit before binding.
2. Check the lease again. If it has lapsed or disappeared, acknowledge revocation and exit before binding.
3. Bind, call `listen()` and record the host and port from `getsockname()`, PID, nonce, kind and timestamp in `listening.<pid>.<nonce>.<kind>`. Receipts, revocations and faults use atomic rename with a direct-write fallback. A failed receipt fallback triggers a fault.

The runner must confirm the worker's loopback listener before 20 seconds elapse on its monotonic clock. The time includes the final `lsof` check. The daemon guard then accepts only `127.0.0.1` and `::1`. Within five seconds every instance observed during startup must advance its own heartbeat and supply matching intents and receipts under its own nonce. SOCKS is required. This route sets `http_port` to zero, so HTTP is disabled. A nonzero setting requires HTTP too.

The worker writes `tailscaled.pid` as soon as it spawns a daemon. The guard remembers every decimal PID from 2 to 2147483647 it reads, even if another daemon replaces it before its first heartbeat. Markers can arrive later. At readiness and again at final inspection, every PID seen so far must match a single instance with a heartbeat and paired intents and receipts for the required listeners. The current PID must match an advancing heartbeat at readiness and a complete instance just before stop. The receipt distinguishes all observed PIDs, unmatched PIDs, matches while running and the match immediately before stop. The worker removes the pidfile when it reaps the daemon. A pidfile left after shutdown fails the run and keeps the directory. The guard never infers ownership or signals a PID from this file.

The one-second deadline applies to observed heartbeat changes. The guard measures time from the worker's exit event on the reader's monotonic clock. A change observed more than one second later fails the check, even if the daemon goes quiet soon afterwards. The reader uses the heartbeat timestamp only to detect changes. A paused daemon whose heartbeat does not advance can outlive the worker by more than one second without the guard detecting it.

The guard also waits up to five seconds for all heartbeats to stay unchanged for 500 ms. It then stops renewing, removes the token and checks again. Activity through the first deadline, a heartbeat change after revocation or a new acknowledgement after the initial shutdown inspection fails the test. An acknowledgement already present at that inspection reports lease loss before shutdown. It cannot distinguish a stalled runner from a token read error.

The guard keeps evidence from startup and both observation windows. For the worker's SOCKS port and each distinct daemon endpoint, including replacements, it binds on loopback, closes its probe socket and runs `lsof -nP -iTCP:<port> -sTCP:LISTEN` across interfaces. Both the bind and a clean no-match result must succeed. A missing command, timeout, diagnostic or unrecognized output makes the result inconclusive. Each `lsof` invocation has its own timeout, three seconds at startup and five seconds during cleanup. On timeout the runner kills and waits for its own `lsof` child. The listing never authorizes a signal to a listener.

The guard inspects the directory again after the probes. Every observed instance needs heartbeat evidence and the required listeners. Every intent needs a matching valid receipt and vice versa. A listener first seen after probing has an inconclusive result even if its address was probed for another instance. Missing or invalid evidence, unexpected HTTP, occupied ports and inconclusive checks fail the run and keep the directory named in the error.

The runner prints the path of a JSON receipt beside the scratch engine directory as `<engine-directory>.egress.json`. It records the daemon verdict, worker exit details, per-instance markers, listener addresses and port results. The runner resolves `lsof` once on `PATH` at startup and records the absolute path in `lsofPath`. Only `PATH` is passed to `lsof` and the preflight Python process.

An unreadable heartbeat or marker at any inspection, including just before the stop request, sets `unreadable` even if later reads succeed. If an inspection finds a previously observed daemon marker missing, the guard records its full filename in `vanished` and fails the run even if the file reappears. It cannot detect a removal and restoration entirely between inspections. If token removal fails, the guard still runs the second observation window and port probes and records the error in `revocationError`. The verdict describes marker and lease observations only. Check the command's exit status for the full result.

The guard writes the JSON receipt and reads it back to confirm it matches. The runner removes the daemon directory only after the exercise, worker exit, daemon and port checks, receipt confirmation and all four canary scans succeed. Any earlier failure leaves the directory in place and names it in the error.

An instance paused after the second lease check can still bind after revocation. Its intent was already published, so a missing receipt fails inspection even if the bind never happened. An instance publishing an intent after the final inspection must still check the removed token before binding. The checks cannot prove process exit. A paused daemon can miss both windows, and failure of both fault-marker writes can leave no record of the fault. A successful bind shows availability only at that instant. A failed bind cannot identify the owner.

Once the engine and database are ready, cleanup scans worker output, PostgreSQL logs, engine spans and engine logs for the synthetic response and database password, even after a launch, assertion, worker or daemon failure. The test preserves multiple failures and reports success only after cleanup finishes.
