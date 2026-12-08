# gateway

**Where it sits.** iii's `llm-router` and `provider-*` workers are the model layer; this worker does not replace them. The front door is the address their requests go to: a provider's `api_url`. So any worker that calls `router::*`, one pulled from the registry included, gets the subscriptions behind CLIProxyAPI without being changed.

The model front door for an iii engine, in front of [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI). Two jobs:

- **The front door** listens on an address of its own and relays model traffic to the proxy, byte for byte: any path, streams and WebSockets included. iii's `llm-router` providers, coding tools and other programs call it as they would call the proxy, so nothing on the engine signs in to a subscription itself. Each request is recorded as one call of `gateway::turn`, with the caller, model, outcome, timings and tokens, never the text.
- **Reads** of the proxy's management API: the subscription accounts it holds, how much of every account's limits is used and when they reset, the models it serves, and the requests each account served. GET only; nothing here can change a proxy.

Steering accounts and reading the proxy's usage feed come later.

## Install

```sh
iii call compose::add worker=gateway
```

## Quickstart

With an instance in the settings ([Configuration](#configuration)):

```sh
iii call gateway::status
# { "instance": "main", "version": "…", "routingStrategy": "…", "usageStatistics": true,
#   "accounts": { "claude": { "total": 2, "available": 2, "succeeded": …, "failed": … } } }

iii call gateway::accounts::list instance=main
# { "instance": "main", "observedAt": "…", "accounts": [{ "label": "claude-work", "kind": "claude", "available": true,
#   "limits": { "windows": [{ "name": "7d", "usedPercent": 42, "resetsAt": "…" }], "signals": { … } }, … }] }
```

## Configuration

Entry `gateway` in iii's configuration worker. A change applies to the next call, without a restart. A new `listen` moves the front door at once: the old address stops taking connections, answers already streaming there finish within `streamTotalMinutes` and are then cut, and the new one opens. At shutdown, open connections get 5 seconds.

| Setting | Default | What it does |
| --- | --- | --- |
| `instances` | `[]` | The instances, the first one the default and the one the front door relays to. Each has `name`, `url`, `managementKey` (`secret://NAME`), `labels` (account index to name) and, when model traffic goes elsewhere than `url`, `trafficUrl`. |
| `listen` | `127.0.0.1:8317` | Where the front door listens, `host:port`; empty turns it off |
| `connectSeconds` | `10` | How long the front door waits for the proxy to accept a connection |
| `streamIdleSeconds` | `120` | How long an answer may be silent before it is cut |
| `streamTotalMinutes` | `25` | The longest one answer may stream |
| `requestSeconds` | `15` | How long one management read may take before it fails as unreachable |

```json
{
  "id": "gateway",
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

`url` is where `/v0/management/` is answered (a trailing `/v0/management` is ignored): the proxy itself, with `remote-management.allow-remote: true` and a key set, or a management front that forwards `/v0/management/` with its own copy of the proxy's key, such as CPA Manager Plus (then `managementKey` is the front's admin key). Store the key in iii's `secrets` worker with `gateway` among its consumers.

**A refused key is not sent twice.** CLIProxyAPI bans an address for 30 minutes after 5 refused management keys. Until the proxy has accepted a key, the worker sends it on one request at a time, however many calls arrive together. After a 401 it keeps a hash of that key for 30 minutes and answers `ManagementRefused` with `remembered: true` without sending it; a rotated key is tried at once. A 403 means the proxy refuses management from this address (remote management off, or a ban); its reason is passed on.

**A private certificate authority:** Node does not read the system's trust store by default. Start the worker with `NODE_OPTIONS=--use-system-ca` or `NODE_EXTRA_CA_CERTS=<file>` when the instance's certificate comes from one.

## Functions

| Function | Input | Returns | Fails with |
| --- | --- | --- | --- |
| `gateway::status` | `{ "instance"?: string }` | version, commit, build date, `usageStatistics`, `routingStrategy`, accounts counted by vendor | any read failure |
| `gateway::accounts::list` | `{ "instance"?: string }` | every account: `label`, `index`, `kind`, `plan`, `enabled`, `available`, `status`, `cooldowns`, `lastError`, `nextRetryAt`, `limits`, `modelLimits` | any read failure |
| `gateway::models::list` | `{ "instance"?: string }` | the models, each with its vendors and number of accounts | any read failure |
| `gateway::usage::read` | `{ "instance"?: string }` | per account: requests succeeded and failed since the proxy started, and per 10 minutes for the last 200 minutes | any read failure |
| `gateway::accounts::set-enabled` | `{ "index": string, "enabled": boolean, "instance"?: string }` | `{ index, enabled }` | a read failure, `AccountNotFound` |
| `gateway::accounts::remove` | `{ "index": string, "instance"?: string }` | `{ index, removed }` | a read failure, `AccountNotFound` |
| `gateway::sign-in::start` | `{ "provider": "claude" \| "codex" \| "xai" \| "antigravity" \| "kimi" \| "devin" \| "meta", "instance"?: string }` | `{ provider, state, url, flow, userCode? }`: `flow` is `redirect` or `device` | a read failure, `SignInRefused` |
| `gateway::sign-in::finish` | `{ "provider", "state", "redirectUrl", "instance"? }` | `{ status: wait \| ok \| error, error? }` | a read failure, `SignInRefused` |
| `gateway::sign-in::status` | `{ "state", "instance"? }` | `{ status, error? }` | any read failure |
| `gateway::sign-in::cancel` | `{ "state", "instance"? }` | `{ cancelled }` | any read failure |
| `gateway::turn` | one turn's facts | `{}` | private: only the worker calls it, once per relayed request; observe it to react to turns |

`instance` is a name from the settings; without it the first instance is read. An account is named by its `index` from `gateway::accounts::list`; the proxy's file name for it, which holds the email, is looked up there and sent only to the proxy.

**Signing in** runs the proxy's own OAuth sessions. In a redirect flow (Claude, Codex, Antigravity, Devin) the person opens `url`, signs in, and the browser lands on an address on localhost or 127.0.0.1 that may not load: `gateway::sign-in::finish` hands that address over. When the proxy can take that address itself, the sign-in completes without it, and `gateway::sign-in::status` says ok. In a device flow (xAI, Meta, Kimi) the person enters `userCode` at `url`, and only `status` follows.

## The accounts page

The worker puts a page into iii's console, **Models**, the way a stock worker does: `ui/` is built with `@iii-dev/console-ui` (`node ui/build.mjs`; `pnpm pack-worker` runs it), and an internal function of the worker serves `ui/dist` to the console through `ade::ui::asset`. It shows, per lab, whether there are enough accounts (health, weekly and 5-hour left, the age of the readings, and a verdict), each account with its limit windows, and turning accounts off and on, removing them and signing new ones in. A capacity forecast, banked resets and usage history are not on it yet: nothing records the readings over time.

**Read failures:** `UnknownInstance` (no instance by that name, or none configured), `KeyUnavailable` (the key's `secret://` reference did not resolve), `ManagementRefused` (401 or 403), `InstanceUnreachable` (no connection, an address that is no URL, or no full answer within `requestSeconds`), `UnexpectedAnswer` (another status, or a body that is not CLIProxyAPI v8.1's).

### Limits

`limits` is what the vendor said on the last answer the account gave, as the proxy recorded it (`quota.signals` in its account list), read into windows:

| Field | Meaning |
| --- | --- |
| `name` | The vendor's window: `7d`, `5h`, or per-model ones such as `7d_oi` for Claude; `primary`, `secondary` or a named additional limit for Codex. A window the vendor reports as 0 minutes long is left out. |
| `usedPercent`, `leftPercent` | Claude sends a fraction (`utilization` 0.85 is 85 percent), Codex a percent |
| `resetsAt` | When the window resets, from the vendor's Unix time (or, for Codex, seconds after the answer) |
| `status` | The vendor's word: `allowed`, `allowed_warning`, `rejected` |
| `windowMinutes`, `limitReached` | When the vendor sends them |

`signals` keeps every limit header as recorded, except Claude's `*-Usage-Scope`, which identifies rather than measures. `modelLimits` holds the same per model. An account that has served nothing since the proxy started has no figures; the worker never sends a request to get some.

Claude subscription answers carry the weekly window (`7d`) and the overall status, and on some models a further weekly window such as `7d_oi`; a `5h` window is read when the vendor sends one. Codex answers carry `x-codex-primary-used-percent`, `-window-minutes`, `-reset-at` and `-reset-after-seconds`, and the same for `secondary`; which window is the week is told by its minutes (10080), not its name, and a plan with one window reports the other as 0 minutes. Codex also sends credits (`x-codex-credits-*`) and its active limit, kept in `signals`.

### What is never returned

The proxy's account list also holds email addresses, file paths, account ids and, for API keys from its config, the key itself. The worker decodes an allowlist of fields, so none of them reaches a result or a wide event. Accounts are named by the instance's `labels` setting, else `<kind>-<first 6 of index>`; `index` is the proxy's own hash for the account. A vendor error keeps its type and message, with email addresses replaced by `[email]`.

## The front door

It listens on `listen` and relays every request to the first instance's `trafficUrl` (else its `url`):

- **Untouched.** Method, path, query, headers and body go to the proxy as they came, repeated headers kept; the answer comes back the same way, piece by piece as the proxy sends it. Only hop-by-hop headers (`Connection`, `Transfer-Encoding`, …) belong to each side's own connection, and `Host` names the proxy.
- **WebSockets** are relayed as bytes after the handshake, in both directions.
- **No key of its own.** The caller's key (`Authorization` or `x-api-key`) passes through and the proxy checks it. So a caller needs a client key of the proxy, as it would to call the proxy directly.
- **Limits** (settings): connecting (`connectSeconds`), silence once an answer has started (`streamIdleSeconds`; the wait for its first byte counts only against the total), one answer in total (`streamTotalMinutes`). A WebSocket has the same idle and total limits, on traffic in either direction. A caller that hangs up closes the request to the proxy at once, so the vendor stops too.
- **Each turn is recorded** after it ends, as one call of `gateway::turn`: one trace and one wide event on the engine. It holds the caller's key as `key-<first 6 of its SHA-256>`, the user agent's first word, the conversation (the tool's thread id, hashed, when it sends one), path, status, outcome, time to the first byte, duration, the model and tokens read from the answer, and the proxy's `X-Cpa-Trace-Id`. Model and tokens are read from a copy of the answer (decompressed first when the proxy compressed it): only the `model` and `usage` fields, for Anthropic Messages, OpenAI Responses and Chat Completions, streamed or whole. No text of a request or an answer is kept or logged. A record that cannot be sent never holds up or breaks the relay.
- **One wide event per conversation** as well: its model turns and failures add up (turns, failures, tokens, time) and come out when it has been quiet for an hour. A caller that sends no thread id has one conversation per key and tool.
- **Which account served a turn** is not in the proxy's answer; it comes with the proxy's usage feed, later.

### iii's own models through it

iii's `llm-router` takes each provider's address and key from its configuration entry (`default-llm-router` under Compose). Pointing iii's stock providers at the front door gives every agent on the engine, the harness included, the proxy's models, with no sign-in on the engine. One provider per family the proxy serves, each on the surface it speaks:

```json
{
  "id": "default-llm-router",
  "value": {
    "providers": {
      "anthropic": {
        "api_key": "secret://PROXY_CLIENT_KEY",
        "api_url": "http://127.0.0.1:8317/v1/messages"
      },
      "openai": {
        "api_key": "secret://PROXY_CLIENT_KEY",
        "api_url": "http://127.0.0.1:8317/v1/responses"
      },
      "xai": {
        "api_key": "secret://PROXY_CLIENT_KEY",
        "api_url": "http://127.0.0.1:8317/v1/chat/completions"
      }
    }
  }
}
```

`PROXY_CLIENT_KEY` is a client key of the proxy (one of its `api-keys`), stored in iii's `secrets` worker with `llm-router` as its consumer: the router resolves it for its providers. The proxy's `/v1/models` fills the router's catalog, so the console's setup lists the providers as connected. Each provider keeps its own family from that list: `provider-openai` the GPT chat models, `provider-xai` the Grok chat models (`provider-xai` must be running on the engine). `provider-anthropic` 1.3.8 takes every row it is given, and on its Anthropic surface CLIProxyAPI lists all of its models, the other vendors' under rewritten `claude-fable-5-dd-…` names; until iii-hq/workers#2109 is released the router shows those under `anthropic` too (they answer, under the wrong provider). The proxy answers token-count requests (`…/input_tokens`) with 404; the providers then count locally.

A family with no stock provider of its own that can be pointed here (Gemini, whose `provider-gemini` speaks the Interactions API, or an OpenAI-compatible upstream configured in the proxy) is still reachable through the proxy's OpenAI surface: a provider that speaks Chat Completions, such as `provider-openrouter`, pointed at `…/v1/chat/completions`.

## Which management calls it makes

Reads: `GET /v0/management/auth-files` (every function but the sign-in ones), `/usage-statistics-enabled` and `/routing/strategy` (`gateway::status`), and `/auth-files/models?name=<account>` once per account (`gateway::models::list`). It never calls `usage-queue`, which removes the records it returns and would take them from any other collector, nor `latest-version` or `api-call`, which make the proxy call out.

Writes: `PATCH /auth-files/status` (`set-enabled`), `DELETE /auth-files?name=<one file>` (`remove`; never `all`), `GET /<vendor>-auth-url?is_webui=true` (`sign-in::start`), `POST /oauth-callback` (`sign-in::finish`), `GET /get-auth-status?state=` (`sign-in::finish` and `::status`) and `DELETE /oauth-session?state=` (`sign-in::cancel`).

## Permissions

The four reads only read, so agents may call them; they show which accounts exist and how much each has used. The writes are for a person on the accounts page, and `iii-permissions.yaml` denies them to agents: a removed account's sign-in is gone. The function that serves the page's files is internal; only the console calls it. `gateway::turn` is private: only the worker itself calls it. `gateway::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

A sign-in's input carries a one-time code, so the worker turns off the SDK's copies of function inputs and outputs in its traces (`III_DISABLE_TRACE_PAYLOADS`). A refusal's reason has file names, host paths, codes and email addresses removed before it is returned or logged.

Each read is one wide event under `gateway`: the instance's name and the accounts by label, with vendor, availability and percent used, or request counts. The address, the key and account emails are never on it. Effect's HTTP client also records one span per request in the engine's traces, with the URL; the account named in a models request is redacted there, and the Authorization header is never recorded.

Each relayed turn is a `gateway::turn` wide event (`gateway.turn`, the facts above), and each conversation one `conversation` session event with the sums. The front door's record of a request is a trace of its own: iii's stock providers send no trace context with their requests (see [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md)), so a harness turn and its `gateway::turn` are two traces, matched by time and model. The harness's own trace carries the model and `gen_ai.usage.*` tokens as well.
