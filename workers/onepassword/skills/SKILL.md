---
name: onepassword
description: >-
  Keeps the secrets worker's values in a 1Password vault, as its backend. Reach for onepassword::status to check why secrets stored in 1Password cannot be read or written: token missing, vault not set or not found, token refused.
---

# onepassword

The `secrets` worker's backend for 1Password. When `secrets` is set to `backend: {provider: worker, worker: onepassword}`, each new secret's value is stored as one item in a 1Password vault through a service account, and `secrets` keeps only the record and this worker's reference to the item. Agents keep using `secrets::*` as before; this worker is where the values sit.

## When to Use

- A `secrets::resolve` or `secrets::set` fails with `BACKEND_AUTH_FAILED`, `SECRET_BACKEND_UNAVAILABLE` or a `BACKEND_ERROR` naming this worker: call `onepassword::status` to see whether the token is set, the vault configured, and the vault reachable.
- Checking a new setup before pointing `secrets` at it: `onepassword::status` should answer `reason: ok`.

## Boundaries

- Do not call `onepassword::secrets::put`, `get` or `delete`: they answer only the `secrets` worker and refuse every other caller with `SECRET_FORBIDDEN`. Store, read and delete values with `secrets::set`, `secrets::resolve` and `secrets::delete`.
- Only `secrets` may read a value. The owner can list items in the console or CLI and remove an unreferenced item in the console. Agents may neither list nor remove items.
- The service account token comes from the worker's environment (`OP_SERVICE_ACCOUNT_TOKEN`); an agent cannot set it. A person fixes `token_missing` or `auth_failed` where the deployment keeps container secrets.
- The vault is a setting a person changes in iii (entry `onepassword`, key `vault`); fix `vault_not_set`, `vault_not_found` or `vault_ambiguous` there.

## Functions

- `onepassword::items` — owner only. Lists unreferenced items or, on request, every owned item with its reference status. Agents must never call it.
- `onepassword::items::remove` — removes one unreferenced item by exact `id` for the console or the secrets worker. Agents must never call it.
- `onepassword::status` — whether the worker can keep secrets now: `token`, `vault`, `reachable`, and `reason` (`ok`, `token_missing`, `token_file_exposed`, `vault_not_set`, `auth_failed`, `vault_not_found`, `vault_ambiguous`, `permission_denied`, `rate_limited`, `unreachable`); `fresh: true` looks again past its answer kept for 15 seconds, at most once every 30 seconds (`checked_at` says when).
- `onepassword::caller-check` — proves the secrets worker refuses a worker that is not one of its managers: `{refused, code}`, `refused: true` with `SECRET_FORBIDDEN`. It asks `secrets::access` to share a reserved name no secret has, so nothing is written whatever secrets answers. A deployment's verify calls it.
- `onepassword::round-trip` — proves the whole path end to end: creates a probe secret of the run's own (`IIIVERIFY_ONEPASSWORD_ROUND_TRIP_…`) as this worker, checks it is kept here, reads it, rotates it, reads it again, deletes it, and waits until its 1Password items are gone. `{ok, step, itemsLeft, code?}`; never a value. Only `iii call` may run it (`iii-cli:…`; others get step `caller`, code `CALLER_REFUSED`), one run at a time (step `busy`), and a failed run deletes the probe it made, and nothing else. A deployment's verify calls it; agents should not.
