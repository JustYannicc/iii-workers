# pools

This opt-in worker verifies team requests with Access, admits them against pool limits, routes them through CLIProxyAPI and delivers usage to Ledger. The ordinary Gateway owns the public endpoint. Model traffic stays on a private Unix socket.

## Install

With no Pools or team settings, the worker registers `pools::status` and reports `ready: false` with reason `stopped` without opening a socket or starting the team runtime. Partial configuration fails startup.

Serving team traffic requires a Linux host with `/usr/bin/python3` and Unix socket peer credentials. Run `pnpm install` at the repository root. Install the Access, Ledger and Events workers from this repository before starting Pools. Use a dedicated operating system account, a private PostgreSQL database for the pool and CLIProxyAPI.

Pools needs stock `secrets` **0.2.6** with a **worker backend** (`backend: { provider: worker, worker: <name> }`). The vault check reads each record's `backend` and requires an exclusive grant to `pools`. A plain `pnpm engine` starts `secrets` 0.2.4, so Pools cannot become ready.

Install and configure a vault worker that serves `<vault-worker>::secrets::put`, `<vault-worker>::secrets::get` and `<vault-worker>::secrets::delete`. This repository provides [`onepassword`](https://github.com/JustYannicc/iii-workers/tree/main/workers/onepassword). Replace `<vault-worker>` with the worker's name and `<dir>` with the directory containing the `secrets` master key file. Apply the override for this scratch engine before loading Pools.

```sh
pnpm engine --with '{"worker":"package://secrets","version":"0.2.6","config_override":{"backend":{"provider":"worker","worker":"<vault-worker>"},"key_file":"<dir>/master.key"}}'
```

`pnpm engine stop` removes the override. The next plain start uses the shared 0.2.4 pin again.

Give the Pools process its own `environment` in Compose. Include `POOLS_SOCKET`, `POOLS_PEER_UID`, `POOLS_PEER_GID` and the team variables under [Configuration](#configuration). Use strings for all values, including numeric IDs. Pass paths to secret files and keep their contents out of Compose.

The following commands load only the Pools bundle on a scratch engine whose dependencies are already running. Run them from the repository root with `POOLS_ENV_JSON` pointing to a private JSON file containing the environment object. Compose passes that object to the worker when it starts.

```sh
: "${POOLS_ENV_JSON:?path to the Pools environment JSON}"
bundle="$(pnpm pack-worker pools)"
dir="$(mktemp -d)"
mkdir "$dir/pools"
tar -xzf "$bundle" -C "$dir/pools"
pools_container() {
  node -e '
    const environment = JSON.parse(require("node:fs").readFileSync(process.env.POOLS_ENV_JSON, "utf8"));
    console.log(JSON.stringify({ worker: process.argv[1], environment }));
  ' "$1"
}
pnpm engine --with "$(pools_container "$dir/pools")"
```

The packaged worker requires Linux peer credentials. Before binding or registering, `requirePeerSupport()` checks that `/usr/bin/python3` can read `SO_PEERCRED`. Each new connection stays paused until `verifyPeer` confirms the Gateway's identity. A failure or timeout closes it. No environment switch enables unverified traffic. The isolated test entry under `tests/` accepts any peer and must stay out of a deployment.

A frozen owner can retain the `pools` name after its database lease expires. Until the engine drops the stale connection, a replacement can exit with `WORKER_NAMESPACE_CONFLICT`. In one pause test the name stayed occupied for about 52 seconds after the first replacement attempt. That delay depends on the engine connection timeout, independently of the lease. The Gateway refuses team traffic when its status poll times out. The Gateway owns that poll. See [iii pull request 2822](https://github.com/iii-hq/iii/pull/2822).

## Quickstart

On a configured Linux host, check the worker's control response on the scratch engine. During startup you may see this response.

```sh
pnpm call pools::status '{}'
# { "protocol": 1, "ready": false, "reason": "starting" }
```

Once ready, the worker returns `{ "protocol": 1, "ready": true }`.

## Configuration

The machine supplies these values before the worker starts.

- Set `POOLS_SOCKET` to an unused absolute path in a directory only the worker can write. The socket is created with mode 0660 and removed on shutdown.
- Set `POOLS_PEER_UID` and `POOLS_PEER_GID` to the Gateway's decimal user and group ids. Use distinct dedicated non-root user ids and the same dedicated primary group with no other groups. See [unix-peer](https://github.com/JustYannicc/iii-workers/tree/main/packages/unix-peer) for socket directory permissions and mount requirements.
- Supply the pool files, sockets, origin, backend and limits in [the team configuration](https://github.com/JustYannicc/iii-workers/tree/main/workers/gateway/src/team/config.ts). Leave `POOL_LISTEN` and `GATEWAY_MODE` unset. `POOL_DRAIN_MS` defaults to 90000 and must be below 120000. It bounds both a vault swap's and a grant redemption's wait for live requests. See [vault recovery](https://github.com/JustYannicc/iii-workers/tree/main/workers/gateway/TEAM.md) before replacing a writer.
- Keep trace payloads disabled.

## Identity routes

The ordinary Gateway hands over the closed table of identity and administration routes in [managed-contract](https://github.com/JustYannicc/iii-workers/tree/main/packages/managed-contract/src/routes.ts) as it hands over model traffic. The worker checks each request again on its own: the exact request target, `POST`, one `Content-Type: application/json`, one `Content-Length` within the row's limit, no `Transfer-Encoding`, `Upgrade`, `Cookie`, `Origin`, `Sec-Fetch-Site` or `X-Api-Key`, and the row's bearer rule. Any other method, and any upgrade, is an empty 404. It answers one request per connection and closes it. While the worker drains or after it stops, every served row answers `503`.

- Device sign-in (`/access/v1/device/start`, `/access/v1/device/poll`), keys (`/access/v1/keys/issue`, `/access/v1/keys/rotate`), `/access/v1/logout` and administrator sign-in (`/access/v1/admin/start`, `/access/v1/admin/complete`) go once through Access's owner-bound exchange. Access's answer passes on a 200; a refusal passes only as one of that row's fixed codes. Anything else answers `502 {"error":"outcome_unknown"}`, or `503 {"error":"managed_unavailable"}` when nothing reached Access.
- `/access/v1/device/start` also has a worker-wide limit of 120 a minute, answering 429. Per-peer limits, connection caps and the failed-verification limit are the ordinary Gateway's.
- Administrator rows need a session from administrator sign-in (`/access/v1/admin/complete`), at most 15 minutes old. The worker verifies the session with Access, reads the body, verifies the session again, then acts. A device session gets `403 {"error":"access_denied"}`, and a session that does not verify gets `401`. Nothing reaches Access's key administration or the router before both checks pass.
  - `/access/v1/keys/list` `{offset}` and `/access/v1/keys/revoke` `{credential}` go to Access's key administration, which checks the session again and records both in `access_audit`. A key that does not exist is `404 {"error":"key_missing"}`.
  - `/pool/v1/models/policy` `{}` answers `{revision, models: [{provider, model, enabled}]}` for the models the administrator is entitled to, with no account names.
  - `/pool/v1/models/set-enabled` `{provider, model, enabled, revision}` changes one model and answers `{revision}`. A stale revision is `409 {"error":"conflict"}`, and a pair the administrator cannot set is `400 {"error":"model_unavailable"}`.
  - `/pool/v1/sign-in/start` `{account}` and `/pool/v1/sign-in/complete` `{account, callback}` connect a pool account through Proxy, which keeps PKCE, the state and the provider exchange. Proxy never receives the session: it gets a binding derived from it under a key the worker makes when it starts, so both steps must come from the same administrator session and the same worker run. After a restart, the old start holds its slot until it expires (up to five minutes): `start` answers `409 {"error":"blocked"}`, and status says `pending`. `start` answers `{url}`, the provider's authorization link. `complete` takes only the provider's exact loopback callback. Once Proxy confirms it stored the credential, it answers `{connected}`, `true` when Proxy already shows the slot connected and `false` until it does (read the status). Both steps take only a slot the deployment signs in, with its provider from the deployment's own slot list. A step Proxy refused without writing anything is `409 {"error":"blocked"}`. A step that may have written is `502 {"error":"outcome_unknown"}`: read the status before anything else.
  - `/pool/v1/sign-in/status` `{account}` answers `{state}` for one slot the deployment signs in:
    - `uncertain`: the account journal holds an unreconciled uncertain outcome. Run the reconciliation in [TEAM.md](https://github.com/JustYannicc/iii-workers/tree/main/workers/gateway/TEAM.md) and never start again.
    - `pending`: the journal holds an entry with no outcome yet, or Proxy holds a pending sign-in or a running credential change.
    - `connected`: the latest sign-in outcome is applied and Proxy shows the slot connected now.
    - `disconnected`: otherwise.

    It names no address, credential, provider account or other slot.
- `/access/v1/tools` answers 404 until it is served.

### Administrator audit

`pool_admin_audit` records administrator steps in the pool's database, beside the route state. Each row holds the pool, the Access caller id, the action, the account slot where the step names one, the outcome (`ok`, `refused`, `blocked` or `uncertain`) and the time. It holds no session, key, request body, URL or token.

- The worker's own database role creates the table on its first administrator step and writes it under the pool lease. No other role needs access to it.
- A row is written after the second session check, with the step's outcome. A session that verified but was refused gets a `refused` row, on the administrator rows that write rows as well as the rest.
  - Reads (`models.read`, `sign-in.status`) and refusals are recorded. Sign-in rows name their account slot.
  - A confirmed key list or revocation is recorded by Access instead.
  - A model change that took effect is recorded by the router in `gateway_policy_audit`.
- If the row cannot be written, the worker withholds the answer. It answers `503`, or `502` when the step applied or may have applied (a stored credential included).
- Restore it with the other pool tables, from the same backup. It is an audit trail: nothing reads it at runtime. An operator reads it with `access_audit` and `gateway_policy_audit` to see what administrators did in a window.

Each request writes one log line, `managed_access`, carrying the row number, status, duration and a fixed phase, and nothing of the request.

## Functions

`pools::status` takes an empty object and returns `{ protocol: 1, ready, reason? }`. The reasons are `starting`, `access_unavailable`, `ledger_unavailable`, `draining` and `stopped`. A worker with no configuration also reports `stopped`. A ready answer cannot authorize a request. Each request needs a fresh Access verdict.

## Permissions

`pools::status` is denied to agents. Apply the same rule at the deployment's approval gate.

## Observability

The status event carries readiness and a closed reason. An unresolved dispatch logs a fixed phase and stops the owner. The replacement recovers unfinished usage and quarantines uncertain vault writes.
