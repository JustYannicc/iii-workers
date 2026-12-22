# client-auth

The auth function for an [`rbac-proxy`](https://github.com/iii-hq/workers/tree/main/rbac-proxy) listener that signs in clients that are not workers. A client is a record in [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): an id, the SHA-256 of its bearer, the exact functions it may call and, for functions that enforce them, the accounts and repositories it is limited to. rbac-proxy calls `client-auth::authenticate` with each connection's upgrade headers; client-auth answers the functions that client may call, and holds every connection of it to a namespace only that answer gives, which any name it declares carries.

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
     on_observer_registration_function_id: client-auth::refuse-observer
     expose_endpoints: [match("/")]
     expose_functions: []
   ```

3. A client is made by `connect::engine-clients::create`, which only connect's own page may call; the page offers no form for it yet. Its bearer goes straight into the secret store.
4. `iii call client-auth::status` lists clients it refuses, with why. `above_ceiling` is a function not on the grantable list, `limits_missing` one that enforces limits for a client that has none (or none naming a repository, where it reads one), and `limits_ignored` one that enforces none for a client that has them. Connect leaves `malformed` and `duplicate` records out before client-auth reads them, so those show only if connect lets one through.

A client connects with `Authorization: Bearer <its key>` and calls its functions as any worker would. It names no namespace of its own: the proxy closes a connection that declares one, `default` included. `client-auth::self` tells it what it may call.

## Configuration

From the environment, read once at start (never a setting, which any caller of `configuration::set` could change):

| Variable | What it is |
| --- | --- |
| `CLIENT_AUTH_PROXY` | The worker name of the rbac-proxy instance whose calls are answered. Unset, every connection is refused. |
| `CLIENT_AUTH_GRANTABLE_FILE` | A JSON array of the exact functions a client may be given, each once: an id, or `{ "id": …, "limits": "account" }` or `"repository"` for one that enforces a client's limits (see Limits). Unset, unreadable, or naming a function no client may have, no client is admitted. |

Whatever the file says, a client is never given a function of `engine::`, `compose::`, `configuration::`, `state::`, `stream::`, `shell::`, `harness::`, `iii::`, `rbac-proxy::`, `client-auth::`, `connect::`, `onepassword::`, `agent-guard::`, `approval::`, `approval-gate::` or `secrets::` (but `secrets::lend::`), nor any `::on-config-change` or `::failure-detail`, nor anything on agent-guard's default deny list.

## What a client gets

- **Admitted:** `allowed_functions` are the record's functions plus `client-auth::self`, nothing by pattern; no registration of functions; and a namespace of its own, `c.<client id>.<generation>`, so the engine names a connection `rbac-proxy:c.<client id>.<generation>::<declared name>` and it can declare itself nowhere else. The generation is a one-way tag of the bearer's digest: a new key for the same client gets a new one. rbac-proxy lets every session call `engine::workers::register`, which a connection needs; the other engine functions it would let through (logs, channels, baggage) are forbidden.
- **Refused:** rbac-proxy answers the upgrade with an `AUTH_ERROR` frame and closes it. The reason is on client-auth's wide event as a word, never in the answer: `caller` (not the proxy), `proxy` (one that holds no session to a namespace), `endpoint`, `origin`, or `key` for no key, an unknown one and one whose record is refused alike, with `list: unavailable` beside it when connect did not answer.
- **Removed or narrowed later:** an open connection keeps its grant until it closes. A worker serving clients asks `client-auth::check` at each call, which reads connect fresh, so what it serves is refused at once. A function that does not ask keeps answering until the connection ends, so give clients only functions that ask, or bound a session's life in the proxy where its version can (`rbac.session_max_age_ms`).
- **A key has no expiry.** It is good until its client is removed in connect.
- **A connection that declares no name has none.** It can call its functions, but `self` and `check` refuse it. A worker that serves clients asks `check`; it never takes a caller for a worker because its name is missing or does not start with `rbac-proxy:`.
- **`check` finds a connection in the engine's listing of workers,** which leaves out one that declared no process id (iii's browser SDK declares none): such a client is refused by whatever asks `check`.

## Limits

A client can be limited to accounts and repositories. Neither rbac-proxy nor client-auth sees what a call is about, so the function compares its own target, and client-auth makes sure that no other kind of function is given to a limited client:

- **The deployment's list says which functions enforce limits,** and how: `account` for one that reads something of an account, `repository` for one that reads one repository. An entry is a claim somebody has to have checked.
- **All or none.** A client with limits is refused whole if it asks for one function that enforces none, and a client without limits if it asks for one that enforces them.
- **At each call** the function asks `client-auth::check` with `applies: "account"` or `"repository"`. That has to be what the list says of it, or the answer is `NotAllowed`. The answer then has `limits`, never empty (without it, refuse the call: that client-auth knows no limits):

  ```json
  {
    "client": "viewer",
    "limits": [
      {
        "service": "gitlab",
        "host": "gitlab.example.com",
        "account": "<connect's account_id>",
        "repositories": ["group/project"]
      }
    ]
  }
  ```

- **The target has to match one entry whole,** compared exactly, letter case included: never the host of one and the repository of another. With no match, or a target that leaves one of them out, the function refuses and sends nothing. For `applies: "account"` the entries name no repositories.
- **The request itself** then goes to that account by its id and that host (connect's **One exact account**), so a rename or a redirect cannot take it elsewhere.
- **A repository is named by its path.** If it is renamed and another takes the path, the limit follows the path.

## What it keeps out

- The engine refuses every observer of `client-auth::authenticate`, whose input holds the bearer, of `client-auth::self`, whose answer is one client's own, and of `client-auth::check`, whose answer is what a client may read.
- The bearer and its digest are never on a wide event, a log line, a failure or an answer. Payload tracing is off in the process.
- Every key is compared with every admitted client in constant time, so the time taken does not say whether a key is known.
- `client-auth::refuse-observer`, as the proxy's `on_observer_registration_function_id`, refuses every client that asks to observe a function: it would see what other callers send and get.
- A limit's account, host and repositories are on no wide event.
- Nothing is cached: connect is read at every authentication and every check.
