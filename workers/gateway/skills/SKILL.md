---
name: gateway
description: >-
  The model front door in front of CLIProxyAPI: relays model traffic from iii's providers and coding tools to the proxy and records each turn, and reads the proxy's subscription accounts, their limits and reset times, its models and request counts.
---

# gateway

The front door listens on its own address and passes model requests to a CLIProxyAPI instance unchanged, streams and WebSockets included, so agents on the engine and coding tools use the proxy's pooled subscriptions without signing in anywhere themselves. iii's `llm-router` reaches it by pointing a provider's `api_url` at it. Every request it relays becomes one call of `gateway::turn`, with caller, model, outcome, timings and tokens and never the text.

CLIProxyAPI pools model subscriptions (Claude, Codex, xAI and others) behind one address. This worker reads what such a proxy knows, through its own management API, and gives it typed functions on the engine: the accounts with their state, cooldowns and the vendor's limit figures (percent used, reset time, per window), the models on offer, and request counts per account. Its accounts page in iii's console (Models) also turns accounts on and off, removes them and signs new ones in, through the proxy's own management calls.

Which proxy is configuration: the worker's `instances` setting lists each instance by name, address and a `secret://` reference to its management key. The address may be the proxy itself or a management front that forwards `/v0/management/` with its own copy of the key, such as CPA Manager Plus. Calls name an instance, or take the first.

## When to Use

- Finding out which model, client and conversation used how many tokens through the front door: observe or search `gateway::turn`.
- Deciding which account or vendor has capacity left before starting long model work.
- Finding out why requests fail with rate limits: which accounts are used up, and when each comes back.
- Checking what a proxy serves (models, vendors) and whether it is reachable and on which version.
- Watching how requests spread over accounts in the last few hours.

## Boundaries

- The reads only read. The writes (turning an account on or off, removing it, signing one in) are for a person on the accounts page; an agent should not call them unasked: removing an account deletes its sign-in on the proxy. It does not change weights or routing.
- Limit figures are what the vendor said on the last answer an account gave. An account that has not served a request since the proxy started has none, and the worker does not send requests to find out.
- Request counts are the proxy's in-memory counters since it last started, not a history. It does not read the proxy's usage queue, which another collector may depend on.
- No tokens, email addresses or API keys are returned. Accounts are named by the instance's `labels` setting, else by vendor and the start of the proxy's account index.

## Functions

- `gateway::status` — an instance's version, whether usage statistics are on, its routing strategy, and its accounts counted by vendor.
- `gateway::accounts::list` — every account with vendor, plan, state, cooldowns, last error, and limit windows with their reset times.
- `gateway::models::list` — the models the instance serves, with the vendors and number of accounts behind each.
- `gateway::turn` — private: one relayed turn's facts, called by the worker itself after each request.
- `gateway::usage::read` — requests succeeded and failed per account since the proxy started, and per 10 minutes for the last 200 minutes.
- `gateway::accounts::set-enabled` — turns an account on or off by its index; a turned-off account keeps its sign-in and serves nothing.
- `gateway::accounts::remove` — removes one account by its index, deleting its sign-in on the proxy; never more than that one.
- `gateway::sign-in::start` — starts a sign-in for a vendor: a url to open, a `state`, and for device flows (xai, meta, kimi) a `userCode` to enter there.
- `gateway::sign-in::finish` — completes a redirect sign-in with the address the browser landed on (localhost or 127.0.0.1); answers wait, ok or error.
- `gateway::sign-in::status` — whether a sign-in has finished: wait, ok or error.
- `gateway::sign-in::cancel` — abandons a sign-in that has not finished.

`gateway::on-config-change` re-reads the settings when the configuration worker reports a change; do not call it.

## Observing events

Observe `gateway::turn` to run something after every model turn that went through the front door, without polling the proxy: count tokens per conversation, notice failures or slow answers. Its input is the turn's facts (see `get function info`); it never carries text or keys. It is private: observe it, do not call it.
