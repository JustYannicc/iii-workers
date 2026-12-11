---
name: luma
description: >-
  Changes on Luma (luma.com) as iii events, for automations: a new event on a watched calendar, a new time or place, a cancellation, registration opening, a place freeing on a full event, a guest registering or checking in at a hosted event. Also any public Luma calendar's events without an account, cancelling a hosted event, and adding guests directly. Use it to start an automation when something changes on Luma; for reading and managing events and guests, use Luma's own MCP server.
---

# luma

This worker is Luma's changes, and what Luma's own MCP server (brought in through `mcp-client` as `mcp::<server>::<tool>`) does not do. That server resolves links, searches public events, lists the person's events, and reads and manages events, guests, approvals, invitations, ticket types, messages and contacts: use it for those. This worker raises `luma::on-change`, reads any public calendar, cancels events and adds guests, with a Luma calendar's API key connected through `connect` (Luma gives keys to calendars on Luma Plus).

It needs `connect` and iii's `web`, `cron` and `state` workers on the same engine.

## When to Use

- To be told when something changes: `luma::watch::add` with a calendar id (`cal-…`) or event id (`evt-…`), then observe `luma::on-change`. Get the id from a link with Luma's MCP server. Hosted calendars and the person's own feed are watched without adding them. `luma::watch::check` looks now instead of waiting.
- What a public calendar has coming up, without following it or any account: `luma::calendars::events`.
- A host cancels an event for good: `luma::events::cancel`, with `refund` for a paid event.
- A host puts people straight on the guest list as Going, with a free ticket: `luma::guests::add`. To invite them instead, use Luma's MCP server.
- A function fails with `NeedsAnotherRoute`: Luma offers no way to do it through its API or MCP server yet; tell the person what it says rather than trying another way.
- `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they connect a key.

## Boundaries

- Registering, buying a ticket, cancelling a registration, the person's own ticket, following a calendar, invitations and check-in fail with `NeedsAnotherRoute` until a signed-in route to luma.com lands. Never work around them.
- Buying is two calls: `luma::registration::quote` prices the ticket, and `luma::registration::buy` takes that whole quote, spends the money only once a person allowed that very call, and refuses with `Changed` if anything moved.
- `luma::tickets::mine` never returns the ticket's QR code or key: they are an entry pass.
- `luma::events::cancel` deletes the event and tells every guest.
- Changes are looked for every `checkEveryMinutes` (10 by default), not as they happen. The first look at a source only remembers it. A watched event's watch ends when the event has ended or is gone.
- A feed has times, place and link, never registration or price.
- `luma::account::change` always fails with `NotPossible`.

## Functions

- `luma::watch::add`, `luma::watch::remove`, `luma::watch::list`, `luma::watch::check` — what is watched for changes; look now.
- `luma::on-change` — raised for each change a look finds; observe it, never call it.
- `luma::watch::tick` — the scheduled look; the engine's cron calls it.
- `luma::calendars::events` — a public calendar's upcoming events, from its public feed.
- `luma::events::cancel` — cancel a hosted event for good.
- `luma::guests::add` — put people on a hosted event's list with a free ticket.
- `luma::registration::form`, `luma::registration::register`, `luma::registration::quote`, `luma::registration::buy`, `luma::registration::cancel`, `luma::tickets::mine`, `luma::calendars::follow`, `luma::calendars::unfollow`, `luma::invitations::list`, `luma::guests::check-in` — the guest's own actions and check-in; each refuses with `NeedsAnotherRoute` for now.
- `luma::account::change` — the account's email, sign-in or deletion; always `NotPossible`.

## Observing events

`luma::on-change` is raised once for each change a look finds. `kind` says what: `event.added`, `event.changed` (with `fields`: name, time, place, and `before`), `event.canceled`, `event.left` (gone from the person's own list: cancelled, or they cancelled or were declined), `registration.opened`, `registration.closed`, `spot.freed`, `guest.registered`, `guest.updated` (with `guest` and `guest_before`). `source.kind` says where: `calendar` or `event` (watched), `hosted`, or `mine`. Observe it to start an automation; filter on `input.kind` and `input.source.id`.

```ts
worker.registerFunction("myapp::on-luma-spot", async ({ input }) => {
  await notify(`A place freed up at ${input.event.name}: ${input.event.url}`);
  return null;
});
worker.observe(
  {
    function_id: "luma::on-change",
    filters: { "input.kind": { $eq: "spot.freed" } },
  },
  "myapp::on-luma-spot"
);
```
