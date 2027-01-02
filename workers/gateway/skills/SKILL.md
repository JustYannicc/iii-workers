---
name: gateway
description: >-
  The model front door in front of CLIProxyAPI: relays model traffic from iii's providers and coding tools to the proxy and records each turn, reads the proxy's subscription accounts, their limits and reset times, its models and request counts, and shows proposed shares of new conversations across each vendor's accounts by what they have left and when it resets.
---

# gateway

The front door listens on its own address and passes model requests to a CLIProxyAPI instance unchanged, including HTTP streams and WebSockets for uncapped keys, so agents on the engine and coding tools use the proxy's pooled subscriptions without signing in anywhere themselves. iii's `llm-router` reaches it by pointing a provider's `api_url` at it. The door records each HTTP request and each upstream Responses turn with `gateway::turn`.

CLIProxyAPI pools model subscriptions (Claude, Codex, xAI and others) behind one address. This worker reads what such a proxy knows, through its own management API, and gives it typed functions on the engine: the accounts with their state, cooldowns and the vendor's limit figures (percent used, reset time, per window), the models on offer, and request counts per account. Its accounts page in iii's console (Models) also turns accounts on and off, removes them and signs new ones in, through the proxy's own management calls.

The balancer works out each account's proposed share of new conversations from what is left of its longest limit window and how soon that window resets. Used-up, refused, cooling, turned-off and unavailable accounts get no share. Watch mode is the default. Watch works out and displays the proposed shares alongside the proxy weights. The shares reach the proxy only once a person applies them on the Models page; `gateway::balance::explain` says for which providers in `applying`.

Callers of the front door may send `X-Signalbox-Priority: high | normal | low` (recorded on the turn without affecting routing). A caller without a session id of its own should send `X-Session-ID` with a stable conversation id, so the proxy keeps the conversation on one account.

Which proxy is configuration: the worker's `instances` setting lists each instance by name, address and a `secret://` reference to its management key. The address may be the proxy itself or a management front that forwards `/v0/management/` with its own copy of the key, such as CPA Manager Plus. Calls name an instance, or take the first.

For historical requests, tokens and estimated API costs, use the usage history functions. Instances with a CPA Manager Plus history source import its recorded attempts into the gateway's local store.

## When to Use

- Finding out which model, client and conversation used how many tokens through the front door: observe or search `gateway::turn`.
- Deciding which account or vendor has capacity left before starting long model work.
- Finding out why requests fail with rate limits: which accounts are used up, and when each comes back.
- Checking what a proxy serves (models, vendors) and whether it is reachable and on which version.
- Comparing usage across labs, models, accounts and date ranges.
- Watching how requests spread over accounts in the last few hours.
- Checking proposed shares and current proxy weights: `gateway::balance::explain` gives each account's share and reason.
- Trying the balancing rule on made-up accounts and readings: `gateway::balance::shares` writes nothing.

## Boundaries

- For `403 cap_not_allowed`, use the capped key’s listed endpoint and exact model ID, including its suffix, and omit `extra_body`. Retrying the same request cannot help.
- For a front-door `429 cap_reached` or `503 cap_unavailable`, respect `Retry-After`. These are daily client key caps, independent of the vendor's quota. A `403 cap_websocket_unsupported` means the key is capped. Use HTTP streaming with an allowed model and endpoint. The cap is enforced on HTTP requests only.
- The model `voice-cleanup` is only for dictation apps, while `dictationCleanup` is on: the door answers it with iii's `voice::cleanup`. On the engine, call that function yourself.
- `POST /v1/audio/speech` is only for apps outside iii, while `readAloud` is on: the door answers it with iii's `voice::speak`. On the engine, call that function yourself.
- Use the Models page for account changes and sign-in. A `DestinationNotAllowed` failure names the instance and the field to check against the worker's `GATEWAY_INSTANCES`.
- Limit figures are what the vendor said on the last answer an account gave. An account that has not served a request since the proxy started has none, and the worker does not send requests to find out.
- The proxy's request counters reset on restart. Historical totals depend on the configured CPA Manager Plus source. Sync runs at startup and when its timer says the history is stale. Reads return the retained rows. Reconciliation checks completed days in the configured time zone.
- Account writes, sign-in and limit resets are app calls from the Models page. Using a reset cannot be undone, so tell the person where the button is and never look for a way around it.
- Usage history includes model, lab and account activity, so its read functions are denied to agents by default. The Models page can still read them.
- A person can set each vendor to `watch` or `off` in `balance.mode`. Only a person on the Models page applies the shares or stops it; ask them to.
- Account emails appear in the account list, usage drilldown and balance explanation when the gateway has them. Use indexes to identify accounts in calls.

## Functions

- `gateway::status` — an instance's version, whether usage statistics are on, its routing strategy, and its accounts counted by vendor.
- `gateway::accounts::list` — every account with vendor, plan, state, cooldowns, last error, and limit windows with their reset times.
- `gateway::models::list` — the models the instance serves, with the vendors and number of accounts behind each.
- `gateway::turn` — private record of a request, Responses turn, failed upstream handshake or other WebSocket session.
- `gateway::caps::list` — the daily limits and separate measured and estimated spend for every client label. Denied to agents by default. A client can read its own cap at `GET /v1/iii/limits`.
- `gateway::history::status` — source, retained time range and row counts by month, last successful sync and last error.
- `gateway::usage::overview` — daily usage by lab and the previous period, with an hourly heatmap and last-hour failures.
- `gateway::usage::series` — daily usage by model and lab.
- `gateway::usage::forecast` — projected requests, tokens and estimated API cost by lab and for the whole pool.
- `gateway::usage::accounts` — usage per account for the requested range. Follow `next` to get the rest.
- `gateway::claude::accounts::describe` — Claude Code account capabilities. Unavailable to agents.
- `gateway::codex::accounts::describe` — Codex account capabilities. Unavailable to agents.
- `gateway::claude::accounts::list` — Claude account usage. Unavailable to agents.
- `gateway::codex::accounts::list` — Codex account usage. Unavailable to agents.
- `gateway::usage::source` — what went through the proxy per UTC day, provider and model, for iii's Usage page. Refused to agents.
- `gateway::usage::read` — requests succeeded and failed per account since the proxy started, and per 10 minutes for the last 200 minutes. Also how many API keys are entered at the proxy per provider, and the requests that went over them.
- `gateway::accounts::set-enabled` — turns an account on or off by its index; a turned-off account keeps its sign-in and serves nothing.
- `gateway::accounts::remove` — removes one account by its index, deleting its sign-in on the proxy; never more than that one.
- `gateway::sign-in::start` — starts a sign-in for a vendor: a url to open, a `state`, and for device flows (xai, meta, kimi) a `userCode` to enter there.
- `gateway::sign-in::finish` — completes a redirect sign-in with the address the browser landed on (localhost or 127.0.0.1); answers wait, ok or error.
- `gateway::sign-in::status` — whether a sign-in has finished: wait, ok or error.
- `gateway::sign-in::cancel` — abandons a sign-in that has not finished.
- `gateway::resets::list` — the limit resets Claude and Codex have given each account. For the Models page only; an agent's call is refused.
- `gateway::resets::use` — uses one reset when a person presses the button on the Models page. An agent, a schedule or another worker is refused.
- `gateway::resets::use-when-empty` — uses one saved Claude reset, but only where the person switched that on (on the Models page; otherwise `nothing: "switched_off"`: tell them, do not call again) and when an account's week is used up, renews in more than 12 hours and no other Claude account has room (or the reset would end within a day). It decides that itself and says what it did, or why `nothing`. Call it when Claude has nothing left; after `lately` with `outcome: "reset"` there is room again. A used reset is gone.
- `gateway::resets::used` — what the gateway used that way, the latest first. For the Models page only; an agent's call is refused.
- `gateway::resets::allow` — the person's switch for `use-when-empty`, on the Models page only; an agent's call is refused.
- `gateway::balance::shares` — the balancing rule, pure: accounts, readings, a time and the rule's settings in; per vendor a share, a weight out of 100 and a reason per account out.
- `gateway::balance::apply` — writes a provider's shares to the proxy from now on, or stops that and puts back what was there; the Models page only.
- `gateway::balance::explain` — the latest balancing result per vendor: mode, each account's left, reset, share, weight, the proxy's weight and why, when it was worked out and what triggered the run.
- `gateway::capacity::runway` — when each kind of account (claude, codex) runs dry at the pace of the last hours, with `dryAt`, `backAt` and each account's longest window; `status: "unknown"` until the gateway has two readings 20 minutes apart. `outlook` says whether the kind runs out within 72 hours (`runs-out` with `from` and `to`, `may-run-out`, `lasts`) by the paces of 3 hours, 24 hours and 7 days; where it is absent, `noOutlook` says why, and neither is there where nothing is left or no account can be used: never take its absence for enough.

Internal functions are `gateway::on-config-change` for reloading settings, `gateway::balance::run` for working out and keeping the proposed shares, and `gateway::history::sync` for importing pages.

## Observing events

Observe the private `gateway::turn` to count tokens per conversation or notice failures and slow answers. Never call it yourself. Filter on `input.transport` for HTTP or WebSocket traffic. Older records carry only `input.websocket`. On `/v1/responses`, count records with a `responseKey`. Each is one generating response with reported usage, including automatic successors. `requestAttribution: "unknown"` means the door could not link the response to a request. When `closedBy` is `"socket"`, read `durationMs` as an upper bound. Use `tokens.total` when the input or output count is missing. A failed handshake gets its own record. Other model sockets yield one record at close. Look for preparations in `gateway.preparation`, unmeasured or ambiguous responses in `gateway.response` and socket errors in `gateway.socket-error`. Exclude these from turn totals. A missing token count means usage is unknown. For an estimated charge, read `estimateReason`, `chargedInput`, `chargedOutput` and `estimatedUsd`. A null amount has no known bound.

```ts
worker.registerFunction("meter::record", async ({ input }) => {
  await recordUsage(input.conversation, input.tokens, input.outcome);
  return null;
});
worker.observe(
  { function_id: "gateway::turn", capture: ["input"] },
  "meter::record"
);
```
