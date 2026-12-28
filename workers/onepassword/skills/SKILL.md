---
name: onepassword
description: >-
  Keeps the secrets worker's values in a 1Password vault, as its backend. Reach for onepassword::status to check why secrets stored in 1Password cannot be read or written: token missing, vault not set or not found, token refused.
---

# onepassword

The `secrets` worker's backend for 1Password. When `secrets` is set to `backend: {provider: worker, worker: onepassword}`, each new secret's value is stored as one item in a 1Password vault, as a service account or through a 1Password Connect server, and `secrets` keeps only the record and this worker's reference to the item. Agents keep using `secrets::*` as before; this worker is where the values sit.

## When to Use

- A `secrets::resolve` or `secrets::set` fails with `BACKEND_AUTH_FAILED`, `SECRET_BACKEND_UNAVAILABLE` or a `BACKEND_ERROR` naming this worker: call `onepassword::status` to see whether the token is set, the vault configured, and the vault reachable.
- Checking a new setup before pointing `secrets` at it: `onepassword::status` should answer `reason: ok`.

## Boundaries

- Do not call `onepassword::secrets::put`, `get` or `delete`: they answer only the `secrets` worker and refuse every other caller with `SECRET_FORBIDDEN`. Store, read and delete values with `secrets::set`, `secrets::resolve` and `secrets::delete`.
- Do not call `onepassword::logins::find` or `release`: they serve the sign-in picker a person uses in iii's browser, and refuse every caller but the `browser` worker (`LOGINS_FORBIDDEN`). No agent can list or fill a person's website logins.
- Do not call `onepassword::keys::list` or `release`: they answer only connect (`KEYS_FORBIDDEN`). To find a key the person keeps in the vault and connect a service with it, call `connect::vault-keys::find`, then `connect::vault-keys::use`; for `github::actions-secret::set`, `connect::vault-keys::copy-for` instead of `use`, which the person has to have turned on by itself (`copy_keys`).
- Only `secrets` may read a value kept for it. The owner can list item titles through the CLI. Agents may do neither.
- The token comes from the worker's environment (`OP_SERVICE_ACCOUNT_TOKEN`, or `OP_CONNECT_TOKEN` for a Connect server); an agent cannot set it. A person fixes `token_missing` or `auth_failed` where the deployment keeps container secrets.
- `not_understood` means that 1Password answered in words the worker does not know, most likely a refusal. If it stays, a person checks the token and its access to the vault at 1Password.
- The vault is a setting a person changes in iii (entry `onepassword`, key `vault`); fix `vault_not_set`, `vault_not_found` or `vault_ambiguous` there.
- `through: connect_server` means every request goes through a 1Password Connect server. On `connect_server_unreachable` a person starts or repairs that server; on `connect_server_address_invalid` they correct `OP_CONNECT_HOST`. The worker never uses the service account in its place, so waiting does not help.

## Functions

- `onepassword::items` — owner only. Lists unreferenced items or, on request, every owned item with its reference status. Agents must never call it.
- `onepassword::status` — whether the worker can keep secrets now: `token`, `vault`, `reachable`, and `reason` (`ok`, `token_missing`, `token_file_exposed`, `vault_not_set`, `auth_failed`, `vault_not_found`, `vault_ambiguous`, `permission_denied`, `rate_limited`, `unreachable`, `not_understood`, `connect_server_address_invalid`, `connect_server_unreachable`), with `through: connect_server` when it goes through a Connect server; `fresh: true` looks again past its answer kept for 15 seconds, as a service account at most once every 30 seconds (`checked_at` says when), and all status calls together 20 times at once, then once every five minutes. An answer with `next_check_at` is the last one repeated, from `checked_at`: call again after that time, not sooner.
- `onepassword::caller-check` — proves the secrets worker refuses a worker that is not one of its managers: `{refused, code}`, `refused: true` with `SECRET_FORBIDDEN`. It asks `secrets::access` to share a reserved name no secret has, so nothing is written whatever secrets answers. A deployment's verify calls it.
- `onepassword::round-trip` — proves the whole path end to end: creates a probe secret of the run's own (`IIIVERIFY_ONEPASSWORD_ROUND_TRIP_…`) as this worker, checks it is kept here, reads it, rotates it, reads it again, deletes it, and waits until its 1Password items are gone. `{ok, step, itemsLeft, code?}`; never a value. Only `iii call` may run it (`iii-cli:…`; others get step `caller`, code `CALLER_REFUSED`), one run at a time (step `busy`), and a failed run deletes the probe it made, and nothing else. A deployment's verify calls it; agents should not.
