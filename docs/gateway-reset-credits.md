# Redeeming a reset credit through the gateway: proposed contract

Status: **proposed, not built.** This document is the text the gateway, the T3 Code client and Account Pools agree on before any code is written.

- **Where the limits contract lives.** The part that exists today is in [the gateway's README](https://github.com/JustYannicc/iii-workers/tree/main/workers/gateway/README.md), "The pool's limits for a client: `GET /v1/iii/limits`".
- **When this is built,** this text moves there and this file goes.

## Scope

- **A personal gateway only.** This is one person redeeming credits of their own accounts, one press at a time. It grants no authority for unattended redemption: nothing here redeems without that person's press on the Models page.
- **Accounts under the team's grant coordination are excluded.** Grant coordination is Watch's (`workers/watch`, its `src/grants/`): it holds its own per-account fence and attempt records. A future team path reuses that coordination, not this contract.
- **How the gateway knows.** Watch exposes no iii function that tells the personal gateway whether an account is under team grant coordination. Eligibility therefore requires an explicit personal allowlist, which fails closed. A gateway setting, `credits.accounts`, names the provider identities of the person's own accounts (Codex's `chatgpt_account_id`). An account not named there has its credits neither listed nor redeemable here, whatever else is true of it. Naming an account that grant coordination manages is an operator error this contract cannot detect. The feature is off while the list is empty.
- **Codex only.**
  - **How it is read:** `GET https://chatgpt.com/backend-api/wham/rate-limit-reset-credits`. Each credit has an `id`, `reset_type: "codex_rate_limits"`, `status: "available"` and `expires_at`.
  - **How it is redeemed:** `POST …/rate-limit-reset-credits/consume` with `{redeem_request_id, credit_id}`. The provider answers `reset`, `nothing_to_reset`, `no_credit` or `already_redeemed`.
  - **Through the proxy:** both requests carry the account's own token, through the proxy's `POST /v0/management/api-call` with `auth_index` and `Authorization: Bearer $TOKEN$`.
  - **Not documented by the provider.** These are the endpoints T3 Code's client calls; the provider publishes no contract for them, so nothing below assumes behaviour beyond what is written here.
- **Claude is out of this contract until one fact is established.** Claude's redeem (`POST /api/organizations/{organizationUuid}/reset_rate_limits`) needs the account's organization id, and it is not yet known whether the proxy's stored Claude sign-in holds it. Until that is shown, Claude credits are neither listed nor redeemable here.

## What it is for

A provider account that has hit its limit may hold a reset credit, a banked offer the provider redeems to refill the limit at once. A client of the front door, such as an editor's agent runner, wants to offer a person the button that redeems it. The client holds only its client key: no operator key and no account identity.

The shape:

1. The client **asks** with its key.
2. The person **confirms** on the gateway's Models page.
3. Only then does the gateway redeem the credit, through the proxy's management API, with its own operator key.

**A client key never spends a credit.** Agents carry the same client key the client does, so no request made with it can tell a person's press from an agent's. That is why the confirmation happens on a page agents cannot reach.

## Seeing credits: an optional field of `GET /v1/iii/limits`

```
credits?: [ { provider: "codex",
              scope: { modelIds: [id…] },   // eligibility: visible models the credit's account serves
              kind: "codex_rate_limits",    // the provider's reset type, passed through
              ref,                          // opaque; see below
              refExpiresAt,                 // when this `ref` stops being accepted
              creditExpiresAt } ]           // the provider's own expiry of the credit
```

- **Banked offers are a thing of their own.** They come only from the provider's credit list above. They are not derived from, and do not feed, the `x-codex-credits-*` usage headers, the estimates (`usedPercent` and the rest), `recovery`, or any team usage. An account holding a credit is not shown as recovering because of it.
- **Left out or empty.** The field is left out when the credits could not be read or the reading is stale: a credit reading is fresh for 10 minutes after it was taken, and it must cover every allowed account that serves a model the key sees. `credits: []` means read, fresh, and there are none.
- **Reading.** The gateway reads credits on its own timer, at most every 5 minutes (a credit read is one provider request per allowed account), and only while some key asked lately. As with the limits, a caller never causes a provider or management request.
- **`scope.modelIds` is eligibility, not identity.** It is a non-empty list, without duplicates, of routed model ids that the asking key can see and the credit's account serves, the same ids the limits use. It is never a credit id or a window key. It is not a promise that every one of those models, or every window, refills: the provider decides what a credit resets. Several offers may carry the same ids, since several accounts serve the same models; only `ref` tells offers apart.
- **The account binding.** The gateway names an account internally by its proxy index together with the provider's own identity for it (Codex's `chatgpt_account_id`), read with the credit list. Neither is ever exposed. A proxy index alone is not a binding: the proxy can hand an index to another account.
- **`ref`.** Sealed (encrypted and authenticated) under a key only the gateway holds, over (the asking key's digest, the account binding, the credit's id, the offered scope, `refExpiresAt`). It is bound to the key that read it, names no account to the client, and is accepted for 10 minutes.
- **What the client does with it.** It keeps the `ref` on its server, never in a page or a log. It reads fresh limits before it assumes anything recovered.

## Asking: `POST /v1/iii/credits/redeem`

**Request.** `{ ref, requestId }`. `requestId` is a UUID the client makes for one press. The key is the client key, as for the limits.

**Answer.** `202` for a new request, with `{ requestId, state, confirmBy, code }` and `Retry-After`. The request keeps the scope the `ref` offered and its account binding.

- `state` starts at `awaiting_confirmation`.
- `confirmBy` is when an unconfirmed request expires: 10 minutes after the ask.
- `code` is a short matching code, four characters, that the client shows and the Models page shows beside the same request, so the person can see it is the request they started. It is unique among the requests the Models page can confirm at the same time: the gateway draws again on a clash.

Nothing reaches the provider at this step.

**Status: `GET /v1/iii/credits/redeem/{requestId}`.** `200`, for the same key only, with one representation for every read: the fields above plus `outcome` and `warning` when they apply. A different key gets 404. While a request awaits confirmation, each status read also checks the key's visibility (below). `Retry-After` is 10 seconds for a normal answer while it awaits, and longer on a `429`.

**Same request again.**

- The same `requestId` with the same intent (the same key, account and credit) returns the stored request in that same representation, also after the `ref` has expired: `202` while it is still open, `200` once it has ended. Two refs naming the same account and credit are the same intent.
- The same `requestId` with another intent is `409 conflict`.

**Bounds.**

- **One spend at a time per account.** While any request on an account is open (`awaiting_confirmation`, `processing`, `unknown`) or held after `unresolved` (below), a new request on that account, for any of its credits, is `409 account_busy`, and the account's credits are not listed. Account exclusion and permanent suppression of an unresolved credit follow the provider account identity across proxy-index changes. A new request for the same unresolved credit is refused, including with a previously issued ref, even after the account hold lifts (`403 ref_refused`). The proxy index is only a binding check, never a new identity to spend under. The same `requestId` with its original intent still returns the existing request.
- At most a few open requests per key digest.
- New requests are rate-limited per key digest; over the limit is `429` with `Retry-After`.
- An unconfirmed request expires at `confirmBy`.

**Refusals before anything is stored.** An invalid, expired or foreign `ref` is `403 ref_refused`. No key, or one the proxy refuses, is `401`, as for the limits.

## Visibility at the press

Which models a key sees is known only by asking the proxy with that key (`GET /v1/models`), as the limits do, and the gateway never stores the key: a digest cannot make that read. So visibility is established by the key's holder, through the status read:

- **Each status read** of a request awaiting confirmation asks the proxy `GET /v1/models` with the key, as a limits read does, and records the check time and the intersection of visible model IDs with the offered scope.
- **A refusal is a revocation.** A proxy 401/403 marks only requests of that key's digest still `awaiting_confirmation` as `refused`, atomically conditional on still `awaiting_confirmation`. A refusal never rewrites `processing`, `unknown`, an outcome or a hold. The reason: `processing` and `unknown` count as open (one spend at a time, above) though their provider request may already have been sent, while `refused` says nothing was sent. Rewriting them would let a request that was sent show `refused`, and would release its account while its result is not known.
- **At the press,** the latest such check must be under 30 seconds old and its recorded intersection non-empty. If it is older, the press sends nothing and leaves the request awaiting: the Models page shows the client has not checked in and keeps **Redeem** disabled until it does. The request still expires at `confirmBy`.

## What the T3 Code client does

The client side of the same behaviour, as T3 Code builds it:

- **Polling.** Its server reads the status every 10 seconds while a request awaits confirmation, independent of any open tab and of its general quota timer, which keeps the check inside the 30-second rule. It honours a longer `Retry-After` on `429`.
- **Suspended or offline.** The client stops checking in; at 30 seconds the Models page disables **Redeem** and says the client has not checked in.
- **On wake.** It reads the status again for the same `requestId` and key and checks `confirmBy`. It never asks again by itself; an expired request shows as expired.
- **Reading the answers.** A left-out `credits` means unavailable; `credits: []` means no offer now; `409 account_busy` means refresh the limits, with no retry of the ask.

## Confirming: on the Models page only

- **What the page shows.** Each open request: the provider, the kind, the credit's expiry, the matching code, and the account's label, which the page already shows its owner. The person presses **Redeem** or **Decline**.
- **The functions behind the press.** They answer the page only: the contract says `callers: "app"`, so the worker serves its own page and refuses agents' sessions and other workers. They are denied to agents in three places:
  1. agent-guard's default deny list;
  2. a `!` rule in the gateway's `iii-permissions.yaml`;
  3. the approval gate's floor, as `never`.

  An agent's browser does not reach the console either, since the browser refuses private and tailnet addresses.

- **Checked again at the press, before anything is sent:**
  - the request is still open, and no other request on the account is `processing`, `unknown` or held;
  - the account is still in `credits.accounts`;
  - the proxy index still holds the same account: the provider identity read now is the one in the binding. An index handed to another account, or an identity that cannot be read, fails;
  - the credit is still listed as available on that account;
  - the account is enabled;
  - the key's latest visibility check, as above: the check is fresh and the account still serves at least one ID in that recorded intersection.

  If any of these fails, the request ends `refused` and nothing is sent, except a stale visibility check, which leaves it awaiting.

- **Running it once.**
  - The record moves from `awaiting_confirmation` to `processing` by compare-and-set, so a second press does nothing.
  - The provider request carries `redeem_request_id` = a UUIDv5 of (account identity, credit). It is never sent twice by this contract (below).
  - On `reset` or `already_redeemed`, the gateway then asks the proxy to clear its cooldown for that account (`POST /v0/management/reset-quota`). A failure there is `warning: "cooldown_not_cleared"`, never a reason to redeem again.
  - The gateway sends only these fixed URLs through `api-call`, from an allowlist in its code. Nothing a client sends becomes a URL or a header.

## States

| `state` | Meaning | Ends it? |
| --- | --- | --- |
| `awaiting_confirmation` | asked, not yet confirmed or declined | no |
| `processing` | confirmed, the provider request is in flight | no |
| `unknown` | the provider request was sent and its answer was lost (a timeout, a restart); waits for the person | no |
| `declined` | the person pressed Decline | yes |
| `expired` | an unconfirmed request reached `confirmBy`; nothing else expires | yes |
| `refused` | a check failed, so nothing was sent | yes |
| `unresolved` | the person closed an `unknown` request; no outcome is known | yes |
| `reset`, `nothing_to_reset`, `no_credit`, `already_redeemed` | the provider's own answer, in `outcome` too | yes |

## `unknown`, and what settles it

Only an authoritative result for the specific redemption can turn unknown into a provider outcome. A missing, expired, filtered or still-listed credit alone leaves the outcome unknown. Expose no outcome, do not clear cooldown, do not resubmit or permit a conflicting redemption while unresolved. A separately verified fresh limits response may inform availability independently.

- **Nothing is ever resent.** The consume request is sent at most once per request, by the press, and never again: not by the gateway, not from the Models page, not by the client. A fixed `redeem_request_id` alone does not prove the provider answers a repeated request for the same redemption without spending again, and nothing establishes that it does:
  - T3 Code's client builds the same UUIDv5 and recognises `already_redeemed`, but its test only shows that two calls send identical bodies, to a stand-in that answers `reset` both times.
  - The provider documents neither deduplication on that id nor a read of one redemption by it.
  - The provider's own open-source Codex client (`openai/codex`, `codex-rs/backend-client/src/client/rate_limit_resets.rs`) sends `redeem_request_id` and says nothing of what the provider does with a repeat.

  So no authoritative result for a lost answer is known to exist. A provider statement of idempotency on `redeem_request_id`, if one appears, is a note for a later revision; it changes nothing here.

- **While it is `unknown`:** the status read answers `200` with `state: "unknown"` and no `outcome` or `warning`; the account is held (one spend at a time, above): no other request on it proceeds and its cooldown is not cleared. Nothing moves it on by itself, and it does not expire.
- **What the client does.** It keeps polling the status read at `Retry-After`. The only request it may repeat is the ask, `POST /v1/iii/credits/redeem` with its original `requestId` and intent, which spends nothing and returns the stored request.
- **On the Models page** it shows with the same matching code and one button, **Close as unresolved**, which runs only when the person presses it. Closing spends nothing and frees nothing by itself: the request ends `unresolved`, with no `outcome` and no `warning`, the cooldown untouched and the account still held. The client sees `200` with `state: "unresolved"` and should read fresh limits before it shows anything as recovered.
- **When the hold lifts.** Only on a fresh, verified reading of where the account stands. That is the first of the gateway's own management readings (the one behind `GET /v1/iii/limits`) that shows all of this:
  - it was observed after the close, and it is within its `freshUntil`;
  - the proxy index still holds the bound account: the provider identity read with it is the one in the binding;
  - the account is enabled and its model list was read;
  - each of the account's Codex windows (`primary` and `secondary`) has a used figure and, when it is spent, a reset time that has not passed.

  A reading that misses any of these leaves the hold in place, and a binding that no longer holds keeps it until the person removes the account from `credits.accounts`. The reading shows in `GET /v1/iii/limits` like any other; it informs availability and never turns the request into an outcome.

- **The credit is never offered again** through the gateway, so no second redemption of it can conflict with the lost one. At worst a credit that was not spent stays unused here. Account exclusion and permanent suppression of an unresolved credit follow the provider account identity across proxy-index changes. A new request for the same unresolved credit is refused, including with a previously issued ref, even after the account hold lifts: it is `403 ref_refused`.

## What is recorded, and what never is

- **In the gateway's state, per request:** the `requestId`, the key's digest, the account binding (proxy index and provider identity), the offered scope, the credit's id, the provider, the kind, the matching code, the times, the latest visibility check, the state, the outcome and any warning; per account, a hold while a request on it is unsettled; and the ids of credits closed `unresolved`. The record is kept for the gateway's own answers and the page.
- **In events and traces:** only the provider, the kind, each state change, the outcome, the warning and durations. **Never** an account's index, provider identity, label or email, a credit id, the key or its digest. Payloads stay out of traces, as for the rest of the worker.

## What only the person decides

Confirming on the Models page, a second press after the one in the client, is the choice recorded here. The alternative is a press in the client alone, with a second key only the client's server holds. Anything running as the person on that machine could read that key, agents with a shell included.
