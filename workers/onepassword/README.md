# onepassword

Keeps the values of iii's [`secrets`](https://github.com/iii-hq/workers/tree/main/secrets) worker in 1Password. With `secrets` set to use it as its backend, each new vault secret's value becomes one item in a 1Password vault, read through a service account; `secrets` keeps the record (name, consumers, fingerprint) and this worker's reference to the item. Only the worker named `secrets` in its own namespace may call the three storage functions.

## Install

```sh
iii call compose::add worker=onepassword
```

It needs `secrets` with worker backends (`backend: {provider: worker, …}`), and a 1Password service account allowed to read and write one vault. The optional `onepassword::items` check also requires a `secrets` worker that provides `secrets::backend-references`.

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
| `onepassword::items` | Lists unreferenced items by default. Set `includeReferenced: true` for all owned items. Only `iii call` may ask | `{items: [{id, title, createdAt, updatedAt, referenced}]}` or `{error: {code, message}}` |
| `onepassword::status` | Whether a usable token is there, a vault is configured, and that vault is reachable. The vault's answer is reused for 15 seconds, so polling it does not cost a 1Password request each time. It is remembered by a hash of the token and the `vault` setting, so a new token or setting is asked about at once, and forgotten when 1Password refuses the token on any call. `{"fresh": true}` asks 1Password again now, past both that answer and the vault remembered for 10 minutes, for one 1Password request, at most once every 30 seconds. During a read cooldown both forms report `rate_limited` and a fresh call gives the time of the refusal in `checked_at` | `{token, vault, reachable, reason}`, and `checked_at` with `fresh` |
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

[1Password limits service accounts](https://developer.1password.com/docs/service-accounts/rate-limits/) by reads and writes separately per token each hour, and by total requests per account each day. This worker allows up to four reads and one write in flight. An ordinary read waits up to four seconds for a free slot. If other reads finish during that wait, it can wait up to eight seconds in total, the default backend timeout in `secrets`. When the wait expires it returns `ONEPASSWORD_UNAVAILABLE` without reaching the SDK. After a rate refusal, calls against that budget return `RATE_LIMITED` locally. A limit during sign-in or an explicit daily limit pauses both budgets. A write that needs a vault lookup or ownership check can still fail during a read limit. A failed cleanup can leave an unreferenced item.

The SDK has no structured reset time. When its error includes the documented retry interval, the worker uses it, bounded to 30 seconds through 24 hours. A generic rate refusal pauses the affected operation for one minute, doubling on repeated limits up to one hour. The first new request after the wait checks for recovery. If the check fails locally or times out, the next request can check again without losing the accumulated backoff. A check still pending after one minute keeps its SDK slot, but another free slot may check for recovery. The worker never starts a second concurrent write. The worker never replays a rate-limited write or serves a saved secret value. Cooldowns live in this process and follow the current token across vault changes. Restarting the worker or replacing the token clears them. A call still waiting to use the previous token fails with `ONEPASSWORD_UNAVAILABLE`.

1Password also refuses simultaneous writes to one vault ("data conflict occurred on the server"; with the SDK 0.5, three of four simultaneous creates failed). The worker therefore creates and deletes items one at a time, and a write that still meets a conflict, from another client writing the vault, is tried again up to three times, 250 ms later each time. After that the call answers `ONEPASSWORD_UNAVAILABLE`. If cleanup fails, check the backend call’s wide event and verify in the private vault whether the item remains. The packaged managed supervisor discards service logs.

## Items

The service account token is never kept in a `secrets` store whose backend is this worker: it would be stored in the vault it unlocks. It comes from this worker's environment or its token file only.

Each secret is a Password item titled with the secret's name, its value in the item's concealed `password` field, tagged `iii-secret`, with a note saying `secrets` keeps it. The reference `secrets` stores is `<vault id>/<item id>`. The worker reads and deletes only items that carry the tag, and never writes over one, so a reference cannot reach another item the service account sees. Editing the value in 1Password works (the next `secrets::resolve` returns it), but `secrets` fingerprints the value it stored, so change values through `secrets::set`.

Run `iii call onepassword::items` as the owner. It reads only active and archived item overviews in the configured vault, keeps those tagged `iii-secret` and compares vault and item ids with `secrets::backend-references`. Times are milliseconds since the Unix epoch. Two items with the same title may have different references. A write may still be committing, so an unreferenced item warrants investigation only. Nothing is deleted.

The call is internal and refuses observers. It requires the CLI's default registered name `iii-cli:call` (`CALLER_REFUSED` otherwise), with the same trust in worker names as the round trip. A missing or failed index read returns `INDEX_UNAVAILABLE` and a malformed reference returns `REFERENCE_INVALID`. Treat either as an unknown result.

## Permissions

Agents may call `onepassword::status`. They may not list items. The three backend functions are denied to agents, and refuse every caller but `secrets` anyway; `onepassword::on-config-change` only re-reads the settings.

## Observability

Each backend call adds its operation (`put`, `get` or `delete`) and outcome to the wide event. A successful call records `created`, `read` or `deleted` as a boolean. A refusal records only a fixed error code alongside the operation, even when the caller is unknown. The worker leaves secret names, values, item references and SDK error messages and class names out of these fields. The usual iii invocation and caller metadata still applies.
