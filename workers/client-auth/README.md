# client-auth

The auth function for an [`rbac-proxy`](https://github.com/iii-hq/workers/tree/main/rbac-proxy) listener that signs in clients that are not workers. A client is a record in [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): an id, the SHA-256 of its bearer, and the exact functions it may call. rbac-proxy calls `client-auth::authenticate` with each connection's upgrade headers; client-auth answers the functions that client may call, and holds every connection of it to a namespace only that answer gives, which any name it declares carries.

## Install

After `pnpm install` at the repository root, pack this worker and connect, and start both on the scratch engine beside iii's `rbac-proxy`.

```sh
connect_bundle="$(pnpm pack-worker connect)"
auth_bundle="$(pnpm pack-worker client-auth)"
dir="$(mktemp -d)"
mkdir "$dir/connect" "$dir/client-auth"
tar -xzf "$connect_bundle" -C "$dir/connect"
tar -xzf "$auth_bundle" -C "$dir/client-auth"
pnpm engine --with "$dir/connect" --with "$dir/client-auth" --with rbac-proxy
```

It reads its clients from connect (`connect::engine-clients::list`) and needs an `rbac-proxy` (1.1.12 or later) in front of the engine with `rbac.auth_function_id: client-auth::authenticate`. Run that proxy with `III_DISABLE_TRACE_PAYLOADS=1` too: it hands the auth function the bearer.

## Quickstart

1. Give client-auth its environment (below) and start it.
2. Point an rbac-proxy instance at it:

   ```yaml
   host: 127.0.0.1
   port: 49210
   rbac:
     auth_function_id: client-auth::authenticate
     expose_endpoints: [match("/")]
     expose_functions: []
   ```

3. A client is made by `connect::engine-clients::create`, which only connect's own page may call; the page offers no form for it yet. Its bearer goes straight into the secret store.
4. `iii call client-auth::status` lists clients it refuses, with why. `above_ceiling` is a function not on the grantable list; connect leaves `malformed`, `duplicate` and `scoped` records out before client-auth reads them, so those show only if connect lets one through.

A client connects with `Authorization: Bearer <its key>` and calls its functions as any worker would. It names no namespace of its own: the proxy closes a connection that declares one, `default` included. `client-auth::self` tells it what it may call.

## Configuration

From the environment, read once at start (never a setting, which any caller of `configuration::set` could change):

| Variable | What it is |
| --- | --- |
| `CLIENT_AUTH_PROXY` | The worker name of the rbac-proxy instance whose calls are answered. Unset, every connection is refused. |
| `CLIENT_AUTH_GRANTABLE_FILE` | A JSON array of exact function ids a client may be given. Unset, unreadable, or naming a function no client may have, no client is admitted. |

Whatever the file says, a client is never given a function of `engine::`, `compose::`, `configuration::`, `state::`, `stream::`, `shell::`, `harness::`, `iii::`, `rbac-proxy::`, `client-auth::`, `connect::`, `onepassword::`, `agent-guard::`, `approval::`, `approval-gate::` or `secrets::` (but `secrets::lend::`), nor any `::on-config-change` or `::failure-detail`, nor anything on agent-guard's default deny list.

## What a client gets

- **Admitted:** `allowed_functions` are the record's functions plus `client-auth::self`, nothing by pattern; no registration of functions; and a namespace of its own, `c.<client id>.<generation>`, so the engine names a connection `rbac-proxy:c.<client id>.<generation>::<declared name>` and it can declare itself nowhere else. The generation is a one-way tag of the bearer's digest: a new key for the same client gets a new one. rbac-proxy lets every session call `engine::workers::register`, which a connection needs; the other engine functions it would let through (logs, channels, baggage) are forbidden.
- **Refused:** rbac-proxy answers the upgrade with an `AUTH_ERROR` frame and closes it. The reason is on client-auth's wide event as a word, never in the answer: `caller` (not the proxy), `proxy` (one that holds no session to a namespace), `endpoint`, `origin`, or `key` for no key, an unknown one and one whose record is refused alike, with `list: unavailable` beside it when connect did not answer.
- **Removed or narrowed later:** an open connection keeps its grant until it closes. A worker serving clients asks `client-auth::check` at each call, which reads connect fresh, so what it serves is refused at once. A function that does not ask keeps answering until the connection ends, so give clients only functions that ask, or bound a session's life in the proxy where its version can (`rbac.session_max_age_ms`).
- **A key has no expiry.** It is good until its client is removed in connect.
- **A connection that declares no name has none.** It can call its functions, but `self` and `check` refuse it. A worker that serves clients asks `check`; it never takes a caller for a worker because its name is missing or does not start with `rbac-proxy:`.
- **`check` finds a connection in the engine's listing of workers,** which leaves out one that declared no process id (iii's browser SDK declares none): such a client is refused by whatever asks `check`.

## What it keeps out

- The engine refuses every observer of `client-auth::authenticate`, whose input holds the bearer, and of `client-auth::self`, whose answer is one client's own.
- The bearer and its digest are never on a wide event, a log line, a failure or an answer. Payload tracing is off in the process.
- Every key is compared with every admitted client in constant time, so the time taken does not say whether a key is known.
- Nothing is cached: connect is read at every authentication and every check.
