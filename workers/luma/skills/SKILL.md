---
name: luma
description: >-
  Optional public event alerts and changes on Luma (luma.com) as iii events for automations: a new event on a watched calendar, a new time or place, a cancellation, registration opening, a place freeing on a full event, a guest registering or checking in at a hosted event. Also the person's own actions on luma.com, each after they allow exactly what the page shows: registering, buying a ticket, cancelling, following a calendar, checking a guest in; and public calendar and Discover feeds, cancelling a hosted event, adding guests directly. Use it to start an automation when something changes on Luma, or to act as the person there; for reading and managing events and guests, use Luma's own MCP server.
---

# luma

This worker is Luma's changes, and what Luma's own MCP server (brought in through `mcp-client` as `mcp::<server>::<tool>`) does not do. That server resolves links, searches public events, lists the person's events, and reads and manages events, guests, approvals, invitations, ticket types, messages and contacts: use it for those. This worker reads public calendars and Discover pages without an account and raises `luma::on-change`. Cancelling events and adding guests require a Luma Plus calendar's API key through `connect`.

It needs `connect`, `web-sessions` and iii's `web`, `cron`, `state`, `browser` and `approval-gate` workers on the same engine.

## When to Use

- For personal alerts, watch a public calendar or Discover feed and configure `notify` for the person's own chat. Set `alerts.on` and `alerts.interests` for whole words or phrases in new events' names or places. Use `alerts.sources` to narrow existing watches. Set `alerts.updates` for time and place changes after a confirmed alert.
- For a place freeing up or another change to one event, use `luma::events::watch` with a connected Luma Plus calendar key. Observe first as described below.
- For a calendar or Discover page, observe `luma::on-change` and call `luma::watch::add` with its id. If the answer includes a non-null `notice`, tell the person how to hear changes before promising alerts. Resolve calendar and event links with Luma's MCP server. For a city or community, take `id` from the Discover page's public iCal subscription link. Hosted calendars and the person's own feed are watched without adding them. `luma::watch::check` looks now instead of waiting.
- Use `luma::calendars::events` for upcoming events on a public calendar or Discover page. If either count in `unreadable_events` is nonzero, say the feed had unreadable events and the list may be incomplete.
- A host cancels an event for good: `luma::events::cancel::preview`, then `luma::events::cancel` with what it answered, and `refund` when guests paid.
- A host puts people straight on the guest list as Going, with a free ticket: `luma::guests::add`. The person approving is shown the whole call, every address in it. To invite them instead, use Luma's MCP server.
- A person wants to register, buy a ticket, cancel, follow or unfollow a calendar, or check a guest in: call `luma::prepare` with the `action`, then the action's own function with the `quote`, `shows`, `asked` and `total` it returned, unchanged. The person approves exactly those words, and the page must show exactly `shows` again right before acting; tell them what `shows` and `asked` say before calling.
- What an event offers before registering (ticket types, prices, whether it is a waitlist): `luma::registration::form`, no sign-in needed. Report any `unreadable_ticket_types` before saying which tickets are available. Their own registration: `luma::tickets::mine`; invitations: `luma::invitations::list`. Its page layout is inferred. On `UnexpectedPage`, say the invitations could not be read and leave the count unknown.
- `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they connect a key.

## Boundaries

- Alerts default off. Empty interests silence them. Hosted, personal and individual event watches never alert. Excess alerts over `alerts.mostPerDay` (10 per rolling 24 hours) are dropped. Never retry an ambiguous notification or include interests in a message.
- An action acts only on the person's own allow of that very call (`NeedsPersonApproval` otherwise) and only while the page still shows what they approved (`NotAsAgreed`: prepare again and show them). A quote is used once and expires (`QuoteRefused`: prepare again).
- `NeedsPerson`: show its `fix` (sign in on luma.com again, or confirm a payment) and never retry.
- `luma::registration::buy` spends money with the card or Link saved on Luma, and checkout must show exactly the approved total right before it pays. `luma::registration::register` takes only a ticket whose price reads as free. Check-in names the guest by email.
- `OutcomeUnknown`: the action acted or was sent, and what happened could not be read back; look with `luma::tickets::mine` (for a check-in, on the event's check-in page) before preparing it again, never retry blindly.
- `luma::tickets::mine` never returns the ticket's QR code or key: they are an entry pass.
- `luma::events::cancel` deletes the event; nothing brings it back. Luma tells its guests, after the event's end only those it refunds, and does not refund crypto. `EventChanged`: Luma has the event otherwise than the call said, and nothing was sent.
- Scheduled checks run only while observed, every `checkEveryMinutes` (10 by default). At 0 they pause and new event watches fail. The first check records a baseline.
- A feed has times, place and link, never registration or price.
- `luma::account::change` always fails with `NotPossible`.

## Functions

- `luma::watch::add`, `luma::watch::remove`, `luma::watch::list`, `luma::watch::check` — add or remove by `id` (`cal-…` or `discplace-…`), list watches or look now. Removing one hands it back with its note.
- `luma::events::watch` — follow one event until it ends or is canceled.
- `luma::events::watch-status`, `luma::events::unwatch` — read the last state and untold changes, or stop the watch.
- `luma::events::on-event` — changes for this watch and its final event.
- `luma::events::watch-look`, `luma::on-account-removed` — internal checks and account cleanup. Never call them directly.
- `luma::on-change` — raised for each change a look finds; observe it, never call it.
- `luma::alert` — internal observer for public event alerts through `notify::send`. Never call it directly.
- `luma::watch::tick` — the scheduled look; the engine's cron calls it.
- `luma::calendars::events` — pass a calendar id (`cal-…`) or Discover id (`discplace-…`) as `calendar_id` to read its public feed.
- `luma::events::cancel::preview` — what cancelling would do: name, start, guests going, whether any paid.
- `luma::events::cancel` — cancel a hosted event for good, on the person's approval.
- `luma::guests::add` — put people on a hosted event's list with a free ticket, on the person's approval.
- `luma::registration::form`, `luma::tickets::mine`, `luma::invitations::list` — what an event offers; the person's registration; their invitations.
- `luma::prepare` — get an action ready and stop before it acts: a quote with what the page shows.
- `luma::registration::register`, `luma::registration::buy`, `luma::registration::cancel`, `luma::calendars::follow`, `luma::calendars::unfollow`, `luma::guests::check-in` — the action, on a quote from `luma::prepare`, after the person allowed it.
- `luma::account::change` — the account's email, sign-in or deletion; always `NotPossible`.

## Observing events

1. Choose a `watch_id` and observe `luma::events::on-event` filtered on `input.watch_id` before calling `luma::events::watch`. Pass the same ID, `thing` with `event_id` and optional `account`, and `expires_at` within 30 days. Remove the observer if starting fails.
2. Act on each new item in `items` once by its `event_id`. Check `item.kind` for `spot_freed`, `registration_opened`, `registration_closed`, `rescheduled`, `place_changed`, `ended` or `canceled`. Read details through Luma's MCP server.
3. Unless `final_event` is true, observe again before your turn ends and check `luma::events::watch-status` for `untold`. An hour without an observer ends the watch. To resume, call `watch` again with the same ID and handle any unseen items in its answer, which counts as told.

`luma::on-change` can be raised more than once for a change. Deduplicate on the event and what changed. `kind` says what: `event.added`, `event.changed` (with `fields`: name, time, place, and `before`), `event.canceled`, `event.left` (gone from the person's own list: cancelled, or they cancelled or were declined; or no longer listed on a watched Discover page, which never says why), `registration.opened`, `registration.closed`, `spot.freed`, `guest.registered`, `guest.updated` (with `guest` and `guest_before`). `source.kind` says where: `calendar` (watched calendar or Discover page), `hosted`, or `mine`. Observe it to start an automation; filter on `input.kind` and `input.source.id`.

```ts
worker.registerFunction("myapp::on-luma-spot", async ({ input }) => {
  for (const item of input.items) {
    if (item.kind === "spot_freed")
      await reportOnce(item.event_id, input.snapshot.event_id);
  }
  return null;
});
worker.observe(
  {
    function_id: "luma::events::on-event",
    capture: ["input"],
    filters: { "input.watch_id": { $eq: watchId } },
  },
  "myapp::on-luma-spot"
);
```
