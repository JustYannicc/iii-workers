# signalbox-gateway

Reads [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) instances through their management API: the subscription accounts each one holds, how much of every account's limits is used and when they reset, the models it serves, and the requests each account served. It sends GET requests only; nothing here can change a proxy.

This is the first part of a larger gateway. Serving model traffic, reading the proxy's usage feed and steering accounts come later.

## Functions

| Function | Input | Returns | Fails with |
| --- | --- | --- | --- |
| `gateway::status` | `{ "instance"?: string }` | version, commit, build date, `usageStatistics`, `routingStrategy`, accounts counted by vendor | any read failure |
| `gateway::accounts::list` | `{ "instance"?: string }` | every account: `label`, `index`, `kind`, `plan`, `enabled`, `available`, `status`, `cooldowns`, `lastError`, `nextRetryAt`, `limits`, `modelLimits` | any read failure |
| `gateway::models::list` | `{ "instance"?: string }` | the models, each with its vendors and number of accounts | any read failure |
| `gateway::usage::read` | `{ "instance"?: string }` | per account: requests succeeded and failed since the proxy started, and per 10 minutes for the last 200 minutes | any read failure |

`instance` is a name from the settings; without it the first instance is read.

**Read failures:** `UnknownInstance` (no instance by that name, or none configured), `KeyUnavailable` (the key's `secret://` reference did not resolve), `ManagementRefused` (401 or 403), `InstanceUnreachable` (no connection, an address that is no URL, or no full answer within `requestSeconds`), `UnexpectedAnswer` (another status, or a body that is not CLIProxyAPI v8.1's).

### Limits

`limits` is what the vendor said on the last answer the account gave, as the proxy recorded it (`quota.signals` in its account list), read into windows:

| Field | Meaning |
| --- | --- |
| `name` | The vendor's window: `7d`, `5h`, or per-model ones such as `7d_oi` for Claude; `primary`, `secondary` or a named additional limit for Codex |
| `usedPercent`, `leftPercent` | Claude sends a fraction (`utilization` 0.85 is 85 percent), Codex a percent |
| `resetsAt` | When the window resets, from the vendor's Unix time (or, for Codex, seconds after the answer) |
| `status` | The vendor's word: `allowed`, `allowed_warning`, `rejected` |
| `windowMinutes`, `limitReached` | When the vendor sends them |

`signals` keeps every limit header as recorded, except Claude's `*-Usage-Scope`, which identifies rather than measures. `modelLimits` holds the same per model. An account that has served nothing since the proxy started has no figures; the worker never sends a request to get some.

Claude subscription answers carry the weekly window (`7d`) and the overall status, and on some models a further weekly window such as `7d_oi`; a `5h` window is read when the vendor sends one. Codex fields are read by the names CLIProxyAPI's source gives them (`x-codex-primary-used-percent`, `-window-minutes`, `-reset-at`, `-reset-after-seconds`).

### What is never returned

The proxy's account list also holds email addresses, file paths, account ids and, for API keys from its config, the key itself. The worker decodes an allowlist of fields, so none of them reaches a result or a wide event. Accounts are named by the instance's `labels` setting, else `<kind>-<first 6 of index>`; `index` is the proxy's own hash for the account. A vendor error keeps its type and message, with email addresses replaced by `[email]`.

## Settings

Entry `signalbox-gateway` in iii's configuration worker. A change applies to the next call, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `instances` | `[]` | The instances, the first one the default. Each has `name`, `url`, `managementKey` (`secret://NAME`) and `labels` (account index to name). |
| `requestSeconds` | `15` | How long one request may take before the read fails as unreachable |

```json
{
  "id": "signalbox-gateway",
  "value": {
    "instances": [
      {
        "name": "main",
        "url": "https://proxy.example.com",
        "managementKey": "secret://CLIPROXY_MANAGEMENT_KEY",
        "labels": { "0123456789abcdef": "claude-work" }
      }
    ]
  }
}
```

`url` is where `/v0/management/` is answered (a trailing `/v0/management` is ignored): the proxy itself, with `remote-management.allow-remote: true` and a key set, or a management front that forwards `/v0/management/` with its own copy of the proxy's key, such as CPA Manager Plus (then `managementKey` is the front's admin key). Store the key in iii's `secrets` worker with `signalbox-gateway` among its consumers.

**A refused key is not sent twice.** CLIProxyAPI bans an address for 30 minutes after 5 refused management keys. Until the proxy has accepted a key, the worker sends it on one request at a time, however many calls arrive together. After a 401 it keeps a hash of that key for 30 minutes and answers `ManagementRefused` with `remembered: true` without sending it; a rotated key is tried at once. A 403 means the proxy refuses management from this address (remote management off, or a ban); its reason is passed on.

**A private certificate authority:** Node does not read the system's trust store by default. Start the worker with `NODE_OPTIONS=--use-system-ca` or `NODE_EXTRA_CA_CERTS=<file>` when the instance's certificate comes from one.

## Which management calls it makes

`GET /v0/management/auth-files` (every function), `/usage-statistics-enabled` and `/routing/strategy` (`gateway::status`), and `/auth-files/models?name=<account>` once per account (`gateway::models::list`). It never calls `usage-queue`, which removes the records it returns and would take them from any other collector, nor `latest-version` or `api-call`, which make the proxy call out.

## Permissions

The four functions only read, so agents may call them; they show which accounts exist and how much each has used. `signalbox-gateway::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each call is one wide event under `gateway`: the instance's name and the accounts by label, with vendor, availability and percent used, or request counts. The address, the key and account emails are never on it. Effect's HTTP client also records one span per request in the engine's traces, with the URL; the account named in a models request is redacted there, and the Authorization header is never recorded.
