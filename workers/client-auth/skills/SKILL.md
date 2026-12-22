---
name: client-auth
description: >-
  Signs clients that are not workers in through iii's rbac-proxy: checks a connection's bearer against connect's engine clients and grants exactly the functions that client was given. Reach for it when a worker serving such clients must check, at each call, that the caller may still call it.
---

# client-auth

The auth function behind an `rbac-proxy` listener for clients that are not workers: an app, a phone, a service on another machine. Each client is a record in connect (an id, the SHA-256 of its bearer, the exact functions it may call and any limits), made by `connect::engine-clients::create`, which only connect's own page may call (it has no form for it yet). rbac-proxy calls `client-auth::authenticate` once per connection; a client it admits can call its functions and `client-auth::self`, beyond what a connection needs to declare itself, and a name it declares becomes `rbac-proxy:c.<client id>.<key generation>::<declared name>`, which only this answer can give it.

## When to Use

- A worker that serves signed-in clients asks `client-auth::check` at each call, with the `_caller_worker_id` the engine stamped on that call, so a client removed, narrowed or given a new key is refused at once rather than when its connection ends.
- A function that serves clients limited to accounts or repositories asks the same with `applies: "account"` or `"repository"`, and compares its target with the `limits` in the answer before it sends anything: service, host, account and repository with one entry whole, exactly. No match, a target that leaves one out, or an answer without `limits`, is a refusal.
- A signed-in client reads what it may call with `client-auth::self`.
- An operator's check reads `client-auth::status` for clients refused and why.

## Boundaries

- Agents may call none of its functions.
- `client-auth::authenticate` answers only the worker the machine names as the proxy (`CLIENT_AUTH_PROXY`).
- A client may be given only functions on the deployment's grantable list (`CLIENT_AUTH_GRANTABLE_FILE`), never a function of the engine, compose, configuration, state, a shell, connect, a credential store or the door itself, nor one agents are denied by default. A record that asks for more is refused whole, never narrowed.
- `client-auth::check` refuses a connection that declared no process id, which the engine's listing leaves out, or no name. A caller without a name is not a worker to trust: ask `check`.
- A client with limits may be given only functions the deployment lists as enforcing them, and those only to a client with limits; anything else is refused whole. client-auth never sees a call's target: the function compares it.
- Every refusal is the same `NotAllowed`; it never says whether a key is known.

## Functions

- `client-auth::authenticate` — rbac-proxy's auth function; answers the proxy alone.
- `client-auth::self` — the calling client's id and the functions it may call.
- `client-auth::check` — whether the connection a call came from may call that function now, and the client's limits for one that says it enforces them; `NotAllowed` otherwise, `CallFailed` when connect or the engine cannot answer. Refuse the call on both.
- `client-auth::refuse-observer` — rbac-proxy's hook for observers; refuses every one.
- `client-auth::status` — whether it can answer, the size of the grantable list, and the clients it refuses with why.
