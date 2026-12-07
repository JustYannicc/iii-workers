---
name: signalbox-gateway
description: >-
  Reads CLIProxyAPI instances through their management API: which subscription accounts they hold, how much of each account's limits is used and when they reset, the models they serve, and the requests each account served.
---

# signalbox-gateway

CLIProxyAPI pools model subscriptions (Claude, Codex, xAI and others) behind one address. This worker reads what such a proxy knows, through its own management API, and gives it typed functions on the engine: the accounts with their state, cooldowns and the vendor's limit figures (percent used, reset time, per window), the models on offer, and request counts per account. It writes nothing to the proxy.

Which proxy is configuration: the worker's `instances` setting lists each instance by name, address and a `secret://` reference to its management key. The address may be the proxy itself or a management front that forwards `/v0/management/` with its own copy of the key, such as CPA Manager Plus. Calls name an instance, or take the first.

## When to Use

- Deciding which account or vendor has capacity left before starting long model work.
- Finding out why requests fail with rate limits: which accounts are used up, and when each comes back.
- Checking what a proxy serves (models, vendors) and whether it is reachable and on which version.
- Watching how requests spread over accounts in the last few hours.

## Boundaries

- Reads only. It does not change weights, routing, accounts or sign-ins; there are no functions for that yet.
- Limit figures are what the vendor said on the last answer an account gave. An account that has not served a request since the proxy started has none, and the worker does not send requests to find out.
- Request counts are the proxy's in-memory counters since it last started, not a history. It does not read the proxy's usage queue, which another collector may depend on.
- No tokens, email addresses or API keys are returned. Accounts are named by the instance's `labels` setting, else by vendor and the start of the proxy's account index.

## Functions

- `gateway::status` — an instance's version, whether usage statistics are on, its routing strategy, and its accounts counted by vendor.
- `gateway::accounts::list` — every account with vendor, plan, state, cooldowns, last error, and limit windows with their reset times.
- `gateway::models::list` — the models the instance serves, with the vendors and number of accounts behind each.
- `gateway::usage::read` — requests succeeded and failed per account since the proxy started, and per 10 minutes for the last 200 minutes.

`signalbox-gateway::on-config-change` re-reads the settings when the configuration worker reports a change; do not call it.
