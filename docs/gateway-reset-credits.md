# Redeeming a reset credit through the gateway: proposed contract

Status: **proposed, not built.** This document is the text the gateway, the T3 Code client and Account Pools agree on before any code is written.

- **Where the limits contract lives.** The part that exists today is in [the gateway's README](https://github.com/JustYannicc/iii-workers/tree/main/workers/gateway/README.md), "The pool's limits for a client: `GET /v1/iii/limits`".
- **When this is built,** this text moves there and this file goes.

## What it is for

A provider account that has hit its limit may hold a reset credit, which the provider redeems to refill the limit at once. A client of the front door, such as an editor's agent runner, wants to offer a person the button that redeems it. The client holds only its client key: no operator key and no account identity.

The shape:

1. The client **asks** with its key.
2. The person **confirms** on the gateway's Models page.
3. Only then does the gateway redeem the credit, through the proxy's management API, with its own operator key.

**A client key never spends a credit.** Agents carry the same client key the client does, so no request made with it can tell a person's press from an agent's. That is why the confirmation happens on a page agents cannot reach.

## Scope

- **Codex only.**
  - **How it is read:** `GET https://chatgpt.com/backend-api/wham/rate-limit-reset-credits`. Each credit has an `id`, `reset_type: "codex_rate_limits"`, `status: "available"` and `expires_at`.
  - **How it is redeemed:** `POST …/rate-limit-reset-credits/consume` with `{redeem_request_id, credit_id}`. The provider answers `reset`, `nothing_to_reset`, `no_credit` or `already_redeemed`.
  - **Through the proxy:** both requests carry the account's own token, through the proxy's `POST /v0/management/api-call` with `auth_index` and `Authorization: Bearer $TOKEN$`.
- **Claude is out of this contract until one fact is established.** Claude's redeem (`POST /api/organizations/{organizationUuid}/reset_rate_limits`) needs the account's organization id, and it is not yet known whether the proxy's stored Claude sign-in holds it. Until that is shown, Claude credits are neither listed nor redeemable here.

## Seeing credits: an optional field of `GET /v1/iii/limits`

```
credits?: [ { provider: "codex",
              scope: { modelIds: [id…] },   // the visible models the credit's account serves, as in `recovery`
              kind: "codex_rate_limits",    // the provider's reset type, passed through
              ref,                          // opaque; see below
              refExpiresAt,                 // when this `ref` stops being accepted
              creditExpiresAt } ]           // the provider's own expiry of the credit
```

- **Reading.** The gateway reads credits on its own timer, more slowly than the limits (a credit read is one provider request per account), and only while some key asked lately. As with the limits, a caller never causes a provider or management request.
- **`ref`.** An HMAC, under a key only the gateway holds, over (the asking key's digest, the account's proxy index, the credit's id, `refExpiresAt`). It is bound to the key that read it, names no account, and is accepted for 10 minutes.
- **What the client does with it.** It keeps the `ref` on its server, never in a page or a log. It reads fresh limits before it assumes anything recovered.

## Asking: `POST /v1/iii/credits/redeem`

**Request.** `{ ref, requestId }`. `requestId` is a UUID the client makes for one press. The key is the client key, as for the limits.

**Answer.** `{ requestId, state, confirmBy, code }` with `Retry-After`.

- `state` starts at `awaiting_confirmation`.
- `confirmBy` is when an unconfirmed request expires: 10 minutes after the ask.
- `code` is a short matching code, four characters, that the client shows and the Models page shows beside the same request, so the person can see it is the request they started.

Nothing reaches the provider at this step.

**Status: `GET /v1/iii/credits/redeem/{requestId}`.** Answered for the same key only, with the same fields plus `outcome` and `warning` when they apply. A different key gets 404.

**Same request again.**

- The same `requestId` with the same intent (the same key and the same underlying credit) returns the stored state, also after the `ref` has expired.
- The same `requestId` with another intent is `409 conflict`.

**Bounds.**

- One open request per underlying credit; a second, under another `requestId`, is `409 credit_busy`.
- At most a few open requests per key digest.
- New requests are rate-limited per key digest; over the limit is `429` with `Retry-After`.
- An unconfirmed request expires at `confirmBy`.

**Refusals before anything is stored.** An invalid, expired or foreign `ref` is `403 ref_refused`. No key, or one the proxy refuses, is `401`, as for the limits.

## Confirming: on the Models page only

- **What the page shows.** Each open request: the provider, the kind, the credit's expiry, the matching code, and the account's label, which the page already shows its owner. The person presses **Redeem** or **Decline**.
- **The functions behind the press.** They answer the page only: the contract says `callers: "app"`, so the worker serves its own page and refuses agents' sessions and other workers. They are denied to agents in three places:
  1. agent-guard's default deny list;
  2. a `!` rule in the gateway's `iii-permissions.yaml`;
  3. the approval gate's floor, as `never`.

  An agent's browser does not reach the console either, since the browser refuses private and tailnet addresses.

- **Checked again at the press, before anything is sent:**
  - the request is still open;
  - the credit is still listed as available;
  - its account is enabled;
  - the asking key still sees a model that account serves.

  If any of these fails, the request ends `refused`.

- **Running it once.**
  - The record moves from `awaiting_confirmation` to `processing` by compare-and-set, so a second press does nothing.
  - The provider request carries `redeem_request_id` = a UUIDv5 of (account, credit), the same for every attempt at that credit, so even a repeated provider request answers `already_redeemed`.
  - On `reset` or `already_redeemed`, the gateway then asks the proxy to clear its cooldown for that account (`POST /v0/management/reset-quota`). A failure there is `warning: "cooldown_not_cleared"`, never a reason to redeem again.
  - The gateway sends only these fixed URLs through `api-call`, from an allowlist in its code. Nothing a client sends becomes a URL or a header.

## States

| `state` | Meaning | Ends it? |
| --- | --- | --- |
| `awaiting_confirmation` | asked, not yet confirmed or declined | no |
| `processing` | confirmed, the provider request is in flight | no |
| `unknown` | the provider's answer was lost (a timeout, a restart) and is being reconciled | no |
| `declined` | the person pressed Decline | yes |
| `expired` | not confirmed by `confirmBy` | yes |
| `refused` | a check failed at the press, or reconciliation found the credit still available, so nothing was redeemed | yes |
| `reset`, `nothing_to_reset`, `no_credit`, `already_redeemed` | the provider's own answer, in `outcome` too | yes |

**Reconciling `unknown`.** It is kept. The gateway resolves it only by reading the provider's credit list, which is a read:

- credit no longer available: `already_redeemed`;
- still available: `refused`, with nothing redeemed.

Nothing asks the provider to redeem again by itself. A new press makes a new request, and the fixed `redeem_request_id` makes even that safe.

## What is recorded, and what never is

- **In the gateway's state, per request:** the `requestId`, the key's digest, the account's proxy index, the credit's id, the provider, the kind, the matching code, the times, the state, the outcome and any warning. The record is kept for the gateway's own answers and the page.
- **In events and traces:** only the provider, the kind, each state change, the outcome, the warning and durations. **Never** an account's index, label or email, a credit id, the key or its digest. Payloads stay out of traces, as for the rest of the worker.

## What only the person decides

Confirming on the Models page, a second press after the one in the client, is the choice recorded here. The alternative is a press in the client alone, with a second key only the client's server holds. Anything running as the person on that machine could read that key, agents with a shell included.
