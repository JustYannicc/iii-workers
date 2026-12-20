# onepassword

Keeps the values of iii's [`secrets`](https://github.com/iii-hq/workers/tree/main/secrets) worker in 1Password. With `secrets` set to use it as its backend, each new vault secret's value becomes one item in a 1Password vault, read through a service account; `secrets` keeps the record (name, consumers, fingerprint) and this worker's reference to the item. Only the worker named `secrets` in its own namespace may call the three storage functions.

## Install

```sh
iii call compose::add worker=onepassword
```

It needs `secrets` with worker backends (`backend: {provider: worker, …}`), and a 1Password service account allowed to read and write one vault. Listing and removing unreferenced items also require a `secrets` worker that provides `secrets::backend-references`.

The worker declares its display name and the `vault` field of its settings to Connections. Connect checks availability through `onepassword::status` without requesting a fresh lookup. This can use cached status or look up vault metadata. It reads no items. Whether the secrets worker uses 1Password for new keys is a separate question answered by `connect::keeper::status`.

## Quickstart

1. In 1Password, create a vault for the secrets and a service account that may read, create and delete items in it. Give the worker the token in its environment as `OP_SERVICE_ACCOUNT_TOKEN`, or in a file only the worker's user can read, named by `OP_SERVICE_ACCOUNT_TOKEN_FILE`: never in a file in the project.
2. Name the vault in the worker's settings (entry `default-onepassword` in the default Compose namespace (`onepassword` when started directly)):

   ```sh
   iii call configuration::set --json '{"id":"default-onepassword","value":{"vault":"iii secrets"}}'
   ```

3. Check that the worker reaches it:

   ```sh
   iii call onepassword::status
   # { "token": true, "vault": true, "reachable": true, "reason": "ok" }
   ```

4. Point `secrets` at it, in its settings entry (`secrets`, or `<namespace>-secrets` under Compose):

   ```yaml
   backend:
     provider: worker
     worker: onepassword
   ```

From then on `secrets::set` on a new name stores its value as a 1Password item, and `secrets::resolve` reads it from there. Secrets created before stay where they are.

## Configuration

Entry `default-onepassword` in the default Compose namespace (`onepassword` when started directly). A change applies on the next call, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `orphanAgeHours` | 24 | Minimum age in whole hours (1 to 8760) before an unreferenced item can be removed. A day gives ordinary saves, including retries, ample time to record a new reference |
| `vault` | empty | The vault new items go to, by name or id. Required. Items are read and deleted only in this vault: a reference into any other is refused, so changing it strands the items made before until it is changed back. The vault it names is remembered for 10 minutes, so a put does not list vaults each time |

| Environment | What it is |
| --- | --- |
| `OP_SERVICE_ACCOUNT_TOKEN` | The 1Password service account token. Never a setting, and never a secret of `secrets`, whose values this worker keeps |
| `OP_SERVICE_ACCOUNT_TOKEN_FILE` | A file holding the token on its first line, used when `OP_SERVICE_ACCOUNT_TOKEN` is unset or blank, and only while no other user may read or replace it: a regular file, not a symbolic link, owned by this user with mode 600, in a folder this user owns and no one else may write to (`status` says `token_file_exposed` otherwise). It is read again on every call, so a token put there after the worker started is used on the next call, and a replaced one makes the worker sign in again with it. A token 1Password refuses (revoked, expired) is not kept: the call fails with `BACKEND_AUTH_FAILED`, and the next one signs in again with whatever token is there by then |

The worker sets `III_DISABLE_TRACE_PAYLOADS=1` for its own process, whatever the environment says, so the SDK never copies a value into the engine's traces.

## Functions

| Function | Does | Answers |
| --- | --- | --- |
| `onepassword::secrets::put` | Stores `{name, value}` as a new item, always: a rotation in `secrets` is a new item, and the old one is deleted once `secrets` has saved the switch | `{reference}` |
| `onepassword::secrets::get` | Reads the value of the item at `reference` | `{value}` |
| `onepassword::secrets::delete` | Deletes the item at `reference` | `{deleted}`, false when it was gone |
| `onepassword::items` | Lists unreferenced items by default. Set `includeReferenced: true` for all owned items. Only the console and `iii call` may ask | `{items: [{id, title, createdAt, updatedAt, referenced, removableAt?}]}` or `{error: {code, message}}` |
| `onepassword::items::remove` | Checks one exact item `id` again and removes it only if it is old enough, tagged and still unreferenced | `{count, ids}` with zero or one removal. An unavailable check fails with `RemovalFailed` and a fixed code |
| `onepassword::status` | Whether a usable token is there, a vault is configured, and that vault is reachable. The vault's answer is reused for 15 seconds, so polling it does not cost a 1Password request each time. It is remembered by a hash of the token and the `vault` setting, so a new token or setting is asked about at once, and forgotten when 1Password refuses the token on any call. `{"fresh": true}` asks 1Password again now, past both that answer and the vault remembered for 10 minutes, for one 1Password request, at most once every 30 seconds: anyone may call status, so a fresh call within that gets the last fresh answer, with `checked_at` saying when 1Password was asked | `{token, vault, reachable, reason}`, and `checked_at` with `fresh` |
| `onepassword::caller-check` | Proves the `secrets` worker refuses a worker that is not one of its managers: asks `secrets::access` to share the reserved name `IIIVERIFY_CALLER_CHECK_PROBE`, which no secret has, and reports the answer. A `secrets` with caller checks refuses; a `secrets` without this check answers `SECRET_NOT_FOUND`. Nothing is written either way, and nothing is tried while that name exists | `{refused, code}` |
| `onepassword::round-trip` | Proves the whole path end to end, as a worker of its own: creates a probe secret under a name of the run's own (`IIIVERIFY_ONEPASSWORD_ROUND_TRIP_` and a random part) with itself as its only reader, checks the record says this worker keeps it, reads it back, rotates it, reads it again, deletes it, and waits until every 1Password item made for it is gone. A run that fails part way deletes the probe it made before it answers, and touches no other secret: a probe an interrupted run left stays, under its own name, for a person to delete. Each run spends about six 1Password requests, so only `iii call` runs it (a caller the engine names `iii-cli:…`, as the CLI registers by default; anything else answers step `caller`, code `CALLER_REFUSED`), one run at a time (step `busy` while another runs). The name is a claim, as every worker name is: this keeps honest workers and agents from spending the account's requests, not a process that registers as the CLI. Never a value | `{ok, step, itemsLeft, code?}` |

The first three are the `secrets` worker's backend contract (see its README, "Worker backends"). They are registered `observable: false` and hidden from the engine's default listing. A failure is the reply `{"error": {"code", "message"}}`, with a fixed message that never quotes a value or what 1Password said:

| Code | Means |
| --- | --- |
| `SECRET_FORBIDDEN` | The caller is not the `secrets` worker of this namespace |
| `CALLER_LOOKUP_FAILED` | `engine::workers::list` failed, so the caller is unknown |
| `BACKEND_AUTH_FAILED` | No token is set (`OP_SERVICE_ACCOUNT_TOKEN`, or the file `OP_SERVICE_ACCOUNT_TOKEN_FILE` names), or 1Password refused it |
| `SECRET_NOT_FOUND` | No item at `reference`, or one this worker did not create |
| `REFERENCE_INVALID` | `reference` is not one this worker gave out |
| `VALUE_MISSING` | The item has no `password` field |
| `VAULT_NOT_SET`, `VAULT_NOT_FOUND`, `VAULT_AMBIGUOUS` | The `vault` setting is empty, names no vault the service account sees, or names more than one (set its id) |
| `PERMISSION_DENIED`, `RATE_LIMITED`, `ONEPASSWORD_UNAVAILABLE` | The service account may not do this, has hit 1Password's rate limit, or 1Password failed otherwise |

`status` gives the same causes as `reason`: `ok`, `token_missing`, `token_file_exposed`, `vault_not_set`, `auth_failed`, `vault_not_found`, `vault_ambiguous`, `permission_denied`, `rate_limited` or `unreachable`. It names no item and no value, and anyone may call it.

## Writes and limits

1Password limits service accounts: per token, 1,000 reads and 100 writes an hour on Individual, Families and Teams (10,000 and 1,000 on Business), and per account 1,000 requests a day on Individual and Families, 5,000 on Teams, 50,000 on Business. A call over a limit answers `RATE_LIMITED`. This worker asks only what a call needs (the vault is remembered, `status` reused), and the `secrets` worker reads each item once and keeps the value in memory, so a model request or an API call does not cost a 1Password request.

1Password also refuses simultaneous writes to one vault ("data conflict occurred on the server"; with the SDK 0.5, three of four simultaneous creates failed). The worker therefore creates and deletes items one at a time. A conflicting backend write gets up to three attempts with increasing delays. Orphan removal stops at the first conflict so another attempt must repeat the checks. After that the call answers `ONEPASSWORD_UNAVAILABLE`, and `secrets` keeps the item and logs it, so nothing that may still be in use is lost.

## Items

The service account token is never kept in a `secrets` store whose backend is this worker: it would be stored in the vault it unlocks. It comes from this worker's environment or its token file only.

Each secret is a Password item titled with the secret's name, its value in the item's concealed `password` field, tagged `iii-secret`, with a note saying `secrets` keeps it. The reference `secrets` stores is `<vault id>/<item id>`. The worker reads and deletes only items that carry the tag, and never writes over one, so a reference cannot reach another item the service account sees. Editing the value in 1Password works (the next `secrets::resolve` returns it), but `secrets` fingerprints the value it stored, so change values through `secrets::set`.

Open **1Password** in the console or run `iii call onepassword::items` as the owner. It reads only active and archived item overviews in the configured vault, keeps those tagged `iii-secret` and compares vault and item ids with `secrets::backend-references`. Times are milliseconds since the Unix epoch. Two items with the same title may have different references. Listing never deletes anything.

Review the item id and creation date before pressing **Remove** and confirming the id. The page shows when a protected item becomes eligible (`removableAt` in Unix milliseconds). Refresh after that time. The worker serializes removal with its other writes, lists the configured vault again, checks the exact id and `iii-secret` tag, checks age from creation and reads the complete reference index immediately before deleting. There is no pattern or bulk operation. Missing, untagged, protected or referenced items yield zero removals. An unavailable index (`INDEX_UNAVAILABLE`) or malformed reference (`REFERENCE_INVALID`) stops the operation. Refresh after a lost reply.

A commit suspended longer than the safety interval could lose its item, and closing that gap requires the secrets worker to fence pending writes.

## Permissions

Agents may call `onepassword::status`. Deny them both `onepassword::items` and `onepassword::items::remove` in the guard and approval gate. Both functions are internal and refuse observers. The console can list and remove items. The default CLI identity (`iii-cli:call`) may only list them. The `secrets` worker in the same namespace can request removal by id for its own retries. Other workers, including secret consumers, have no direct access. The worker checks registered names exactly and requires the engine to report the matching namespace for `secrets`.

As with other console pages, the engine identifies the tab by a `browser:` name. It cannot distinguish pages in that tab or prove that a person clicked. Only run this worker on an engine whose connections and console pages you trust.

The three backend functions are denied to agents, and refuse every caller but `secrets` anyway; `onepassword::on-config-change` only re-reads the settings.

## Observability

Each backend call adds its operation (`put`, `get` or `delete`) and outcome to the wide event. A successful call records `created`, `read` or `deleted` as a boolean. A refusal records only a fixed error code alongside the operation, even when the caller is unknown. The worker leaves secret names, values, item references and SDK error messages and class names out of these fields. The usual iii invocation and caller metadata still applies.
