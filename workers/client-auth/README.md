# client-auth

The auth function for an [`rbac-proxy`](https://github.com/iii-hq/workers/tree/main/rbac-proxy) listener that signs in clients that are not workers. A client is a record in [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): an id, the SHA-256 of its bearer, and the exact functions it may call. rbac-proxy calls `client-auth::authenticate` with each connection's upgrade headers; client-auth answers the functions that client may call, and pins every connection of it to a name only that answer gives.

## Install

```sh
iii call compose::add worker=client-auth
```

It reads its clients from connect (`connect::engine-clients::list`) and needs `rbac-proxy` in front of the engine with `rbac.auth_function_id: client-auth::authenticate`. Run that proxy with `III_DISABLE_TRACE_PAYLOADS=1` too: it hands the auth function the bearer.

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

3. Make a client on the Connections page, with the engine as its door and the functions it may call. Its bearer goes straight into the secret store.
4. `iii call client-auth::status` lists clients it refuses, with why: `malformed`, `duplicate`, `above_ceiling` (a function not on the grantable list) or `scoped`.

A client connects with `Authorization: Bearer <its key>` and calls its functions as any worker would. `client-auth::self` tells it what it may call.

## Configuration

From the environment, read once at start (never a setting, which any caller of `configuration::set` could change):

| Variable | What it is |
| --- | --- |
| `CLIENT_AUTH_PROXY` | The worker name of the rbac-proxy instance whose calls are answered. Unset, every connection is refused. |
| `CLIENT_AUTH_GRANTABLE_FILE` | A JSON array of exact function ids a client may be given. Unset, unreadable, or naming a function no client may have, no client is admitted. |

Whatever the file says, a client is never given a function of `engine::`, `compose::`, `configuration::`, `state::`, `shell::`, `harness::`, `iii::`, `rbac-proxy::`, `client-auth::`, `connect::`, `onepassword::`, `agent-guard::`, `approval-gate::`, `secrets::` (but `secrets::lend::`), nor any `::on-config-change` or `::failure-detail`.

## What a client gets

- **Admitted:** `allowed_functions` are the record's functions plus `client-auth::self`, nothing by pattern; no registration; the default namespace only; the prefix `c.<client id>.<generation>`, so the engine names every connection `rbac-proxy:c.<client id>.<generation>::<declared name>`. The generation is a one-way tag of the bearer's digest: a new key for the same client gets a new one.
- **Refused:** rbac-proxy answers the upgrade with an `AUTH_ERROR` frame and closes it. The reason (no key, an unknown key, a key known but not allowed on this path, a browser `Origin`, the client list unavailable) is on client-auth's wide event as a word, never in the answer.
- **Removed or narrowed later:** an open connection keeps its grant until it closes. A worker serving clients asks `client-auth::check` at each call, which reads connect fresh, so what it serves is refused at once. Bound the connection's life with the proxy's own settings.

## What it keeps out

- The bearer and its digest are never on a wide event, a log line, a failure or an answer. Payload tracing is off in the process.
- Every key is compared with every admitted client in constant time, so the time taken does not say whether a key is known.
- Nothing is cached: connect is read at every authentication and every check.
