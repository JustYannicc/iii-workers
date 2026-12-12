---
name: web-sessions
description: >-
  Signed-in web accounts for services that have no API for what a person does on them. Reach for it to understand a NeedsPerson, NotAsAgreed or TooFast failure a service worker passes on; act on the account through the service worker's own functions, and sign accounts in on Connect's page.
---

# web-sessions

Some services have no API for the things a person does in them: a shop's cart, a watch list, a wishlist, a customer account. Their service workers act on the site's own pages instead, through this worker. Each call runs in a private browser tab signed in as an account, at a person's pace, and stays inside the paths the service worker declared. Nobody who calls is given the login or the session.

Agents call none of these functions: agent-guard denies `web-sessions::*`. A site belongs to the service worker that registered it, and only that worker (or Connect, for the account functions) may act on it. An agent uses the service worker's functions (`<service>::…`), and the person connects or forgets an account on Connect's page.

## When to Use

- A service worker failed with `NeedsPerson`: read its `why` and `fix`, and tell the person what to do.
- A write came back with `stopped: "preview"`: show the person the preview the service worker returns, and let them approve it before the service worker runs it again.
- A service worker failed with `NotAsAgreed`: the page no longer shows what the person approved (another price, another item); show them the new preview, never run it again unchanged.

## Boundaries

- Never call `web-sessions::*` yourself: every function is refused to agents, and to any worker that did not register the site.
- web-sessions cannot know a person approved anything. A write goes ahead only after the person's recorded allow for exactly the words of its preview, used once; a hold is not an allow, and an echoed `intent.approved` proves only that the page didn't change.
- Never retry a call that failed with `NeedsPerson`. The account fails fast until the person signs in again. Tell them the `fix`.
- `NeedsPerson` with `payment_confirmation` is about one order, not the account: tell the person to confirm the payment; do not place the order again.
- `PageChanged` means the site changed and the service worker's steps need updating. Retrying doesn't help.
- `TooFast` gives `retry_after_ms`. Wait at least that long, or don't retry. Nothing goes faster than one request a second per account.
- `RouteUnavailable` means the account is set to run where no browser is available yet (another device, a hosted browser, an egress route).

## Functions

- `web-sessions::run` — for service workers: steps on a site's pages as an account; a write stops at its `preview`, and runs again with the preview's digest in `intent.approved` only after the service worker has the person's recorded allow for it.
- `web-sessions::json` — for service workers: one of a site's own JSON endpoints as an account; an answer that is not JSON is refused.
- `web-sessions::download` — for service workers: a file the site's pages offer, as base64.
- `web-sessions::sites::register` — for service workers: declare a site; the first worker to register an id owns it.
- `web-sessions::accounts::list` — for Connect and service workers: accounts with their state (`connected`, `needs_person` with `why`, `signing_in`); never a session.
- `web-sessions::accounts::sign-in` — for Connect and service workers: sign an account in, from the vault when a login reference is given, else in a private tab the person finishes in iii's Browser app.
- `web-sessions::accounts::check` — for Connect and service workers: open the site as the account to see whether it is still signed in; renews the saved session.
- `web-sessions::accounts::forget` — for Connect and service workers: forget an account's saved session.
- `web-sessions::discover` — for Connect and service workers: open a site for the person in iii's Browser app and record which endpoints its pages call, to write a site's description.
- `web-sessions::discoveries::get` — for Connect and service workers: the endpoints the last discovery saw, as method, host and path pattern.
- `web-sessions::accounts::on-changed` — event: an account turned connected or needs its person; observe it, never call it.

## Observing events

`web-sessions::accounts::on-changed` is called with `{ site, account, state, why?, checked_at? }` when an account turns connected or needs its person:

```ts
iii.observe(
  { function_id: "web-sessions::accounts::on-changed", capture: ["input"] },
  "my-worker::on-web-account"
);
```
