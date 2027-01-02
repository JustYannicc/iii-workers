---
name: web-sessions
description: >-
  Signed-in web accounts for services that have no API for what a person does on them. Reach for it to understand a NeedsPerson, NotAsAgreed, MaybeDone or TooFast failure a service worker passes on; use hand-over when a site's owner must send named browser cookies once to an operator-listed bridge.
---

# web-sessions

Some services have no API for the things a person does in them: a shop's cart, a watch list, a wishlist, a customer account. Their service workers act on the site's own pages instead, through this worker. Each call runs in a private browser tab signed in as an account, at a person's pace, and stays inside the paths the service worker declared. Nobody who calls is given the login or the session.

Agents call none of these functions: agent-guard denies `web-sessions::*`. A site belongs to the service worker that registered it, and only that worker (or Connect, for the account functions) may act on it. An agent uses the service worker's functions (`<service>::…`), and the person connects or forgets an account on Connect's page.

The site's owner can start a one-use hand-over when a bridge needs cookies from a browser sign-in. web-sessions opens a private tab, reads only the named cookies after the site reaches the given done pattern, and posts them once to the bridge origin the engine operator listed for that worker. The bridge may store those credentials.

## When to Use

- A service worker failed with `NeedsPerson`: read its `why` and `fix`, and tell the person what to do. For `account_not_found`, ask the person to add the account on Connect’s page. For `sign_in_incomplete`, ask them to sign in again; the tab closes by itself once they are in. If it does not, tell them to press “I'm signed in” beside the account in Connections. For `sign_in_interrupted`, ask them to start a new sign-in in Connections even if the old tab is still open. For `check_refused`, give the HTTP `check_status` if present and try later. For `sign_in_unavailable`, ask the server operator for help if another attempt fails. For `not_confirmed`, the sign-in is kept: the person presses Check again beside the account in Connections and need not sign in again.
- A write came back with `stopped: "preview"`: show the person the preview the service worker returns, and let them approve it before the service worker runs it again.
- A service worker failed with `NotAsAgreed`: the page no longer shows what the person approved (another price, another item); show them the new preview, never run it again unchanged.
- A service worker failed with `MaybeDone`: the step that commits had acted when the run stopped, so the order or message may exist. Read it back (the service worker's list of orders or sent items) before anything else; never run the write again blind.
- A service needs the person to sign in on the site before its owner sends selected cookies to an operator-listed bridge; start a hand-over and read its status.

## Boundaries

- Never call `web-sessions::*` yourself: agent-guard denies these functions. Site functions belong to their registering worker, and `web-sessions::routes::for-host` is only for iii's `browser` worker.
- A hand-over sends only the named cookies to the exact bridge origin the operator listed for the calling worker. Those values become credentials available to the bridge and may be stored in its database; web-sessions does not save them in Connect or its own stores.
- web-sessions cannot know a person approved anything: it proves only that the page showed exactly the approved facts in that run. A service worker's function that spends, sends, acts or deletes for good asks the person first (`requirePersonApproval`, which `pnpm check:worker` holds), takes the approved facts as its arguments, and builds the write with `approvedWrite` (a write through one of the site's endpoints with `approvedJson`); a spend's preview names the total paid, and a send's the recipient or, with no one recipient, what it publishes and who can see it (`published`), a deletion's what goes (`removed`, never only an id), because what a preview does not read is not compared. A hold is not an allow. The preview run acts before anyone approves, so nothing before the commit may spend, send, delete for good, or hold something another person sees: every acting step before it is marked `prepares: true` by the site's author, or the run is refused. The one way a service worker writes it, with the same steps in both functions:

  ```ts
  const steps = [
    goToCheckout,
    {
      do: "preview",
      as: "order",
      fields: { title, quantity, to, amount, currency },
      total: { amount: "amount", currency: "currency" },
    },
    { do: "click", target: { text: "Buy now" }, commits: true },
  ]; // nothing acts between the total and the commit
  const words = (o: Order) =>
    `Buy ${o.quantity} × ${o.title} for ${o.currency} ${o.amount}, to ${o.to}`;
  // Preview: stops before the click and returns what the page shows, for the person.
  const preview = (o: Order) =>
    shop.run({ account, steps, intent: { write: words(o) } });
  // Spend: the person's approval first; then only the approved facts, and the page must show exactly them.
  const buy = implement(buyContract, (o) =>
    Effect.gen(function* () {
      const proof = yield* requirePersonApproval(buyContract);
      const intent = yield* shop.approvedWrite(proof, {
        account,
        steps,
        write: words(o),
        shows: { order: { ...o } },
      });
      return yield* shop.run({ account, steps, intent });
    })
  );
  ```

- Never retry a call that failed with `NeedsPerson`. The account fails fast until the person signs in again. Tell them the `fix`. On a site whose origins each sign in on their own (one store per country), `never_signed_in` can name one origin while the account works on another: the person signs in for that origin on Connect's page.
- `NeedsPerson` with `payment_confirmation` is about one order, not the account: tell the person to confirm the payment; do not place the order again.
- `PageChanged` means the site changed and the service worker's steps need updating. Retrying doesn't help, unless it says the approval is used up: something lay over the button at the click, nothing was done, and the person is asked again.
- `TooFast` gives `retry_after_ms`. Wait at least that long, or don't retry. Nothing goes faster than one request a second per account.
- `RouteUnavailable` means the person put the site or account on a route that is not available now (an egress route that is down or unproven, another device, a hosted browser); its reason names the route. Nothing was sent. The person changes the route in web-sessions' `routes` setting; an agent cannot.

## Functions

- `web-sessions::run` — for service workers: steps on a site's pages as an account, on its first origin or the one `origin` names; a write stops at its `preview`, and the function that asks the person runs the same steps with `approvedWrite` built from the facts the person approved; `MaybeDone` after a step marked `commits`.
- `web-sessions::json` — for service workers: one of a site's own JSON endpoints as an account; an answer that is not JSON is refused.
- `web-sessions::download` — for service workers: a file the site's pages offer, as base64.
- `web-sessions::sites::hosts` — only browser-hints may read registered page hosts.
- `web-sessions::sites::register` — for service workers: declare a site; the first worker to register an id owns it.
- `web-sessions::accounts::list` — for Connect and service workers: accounts with their state (`connected`, `needs_person` with `why`, `signing_in`; `ends_at` on a connected one whose sign-in cannot renew itself, `check_missed` on one whose checks could not finish, `looks_again` on one called signed out that is still looked at again by itself) and each site's `origins`; never a session.
- `web-sessions::accounts::sign-in` — for Connect and service workers: sign an account in, from the vault when a login reference is given, else in a private tab the person finishes in iii's Browser app. The account connects by itself once they are in; “I'm signed in”, beside the account in Connections, is there in case it does not. `origin` picks which of the site's origins it is for.
- `web-sessions::accounts::can-sign-in` — for Connect: whether a sign-in to a site can start now; when not, `why` (`unknown_site`, `route_unavailable`, `browser_unavailable`), a reason in words, and for a route that is not available a `route_state` code and the `route`'s name.
- `web-sessions::accounts::continue` — for Connect: presses “I'm signed in” on the account's waiting sign-in tab, as the tab's own button does; `continued: false` when none waits, with `checking: true` while the sign-in still goes on.
- `web-sessions::accounts::end-sign-in` — for Connect: ends the open sign-in named by its `sign_in_id` because the person chose to stop, and closes its tab; the account and its session stay as they were, and `ended: false` means nothing was changed.
- `web-sessions::accounts::check` — for Connect and service workers: open the site as the account to see whether it is still signed in; renews the saved session. On a `not_confirmed` account, and on any with `kept: true`, it checks the kept sign-in, once a minute at most, and `kept_check` says what came of it.
- `web-sessions::accounts::discard` — for Connect: drop the sign-in kept as `not_confirmed`; the account's own session stays, and is checked on the site.
- `web-sessions::accounts::forget` — for Connect and service workers: forget an account's saved session.
- `web-sessions::discover` — for Connect and service workers: open a site for the person in iii's Browser app and record which endpoints its pages call, to write a site's description.
- `web-sessions::discoveries::get` — for Connect and service workers: the endpoints the last discovery saw, as method, host and path pattern. Report any `problems` before interpreting an empty list. With `account_required`, name the account or use `guest` for a visitor's discovery.
- `web-sessions::routes::for-host` — for iii's browser filtering proxy: before dialing a host, return its site-level route or a refusal.
- `web-sessions::routes::list` — only apps may read which route each site and account is set to.
- `web-sessions::accounts::on-changed` — event: an account turned connected or needs its person; observe it, never call it.
- `web-sessions::hand-over::start` — open a private sign-in tab and send the named cookies once to the operator-listed bridge.
- `web-sessions::hand-over::status` — read the state or sanitized bridge result of a hand-over this worker started.
- `web-sessions::hand-over::cancel` — cancel a waiting hand-over this worker started and close its tab.
- `web-sessions::hand-over::on-done` — event: a hand-over was submitted, refused, cancelled or expired; observe it, never call it.

## Observing events

Observe `web-sessions::accounts::on-changed` when another worker should react to an account becoming connected or needing its person. Observe `web-sessions::hand-over::on-done` when another worker should react to a completed bridge hand-over without polling `web-sessions::hand-over::status`. The worker that started a hand-over can read its result with `status`; observe the event when a different function needs to react. For either event's schema, call `get function info` on its function id.

```ts
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (!url) throw new Error("III_URL must be set");
const worker = registerWorker(url);
worker.registerFunction("my-service::hand-over-finished", async ({ input }) => {
  if (input?.next) await saveNext(input.id, input.next);
  return null;
});
const handOvers = worker.observe(
  {
    function_id: "web-sessions::hand-over::on-done",
    filters: { "input.state": { $eq: "submitted" } },
    capture: ["input"],
  },
  "my-service::hand-over-finished"
);
await handOvers.ready();
```
