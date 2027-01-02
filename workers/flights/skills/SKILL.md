---
name: flights
description: >-
  Find one-way or return flights when someone wants to compare fares, schedules and stops, open the trip in Google Flights or watch for a fare below a limit.
---

# flights

Searches Kiwi.com through the approved `kiwi` server in mcp-client. It gives the cheapest offers first, with local times, flight numbers and links.

## When to Use

- Someone wants flights between two cities or airports on specific dates.
- Someone wants to compare nonstop and connecting options or change cabin or party size.
- Someone wants to hear when the cheapest fare drops below a limit.

## Boundaries

- Resolve relative dates using the person's calendar before searching. Ask if the dates are ambiguous.
- For each offer give the price with its currency, the airlines, the local times and the stops, and mark one with a `ticketWarning` as possibly separate tickets.
- Say once, not for each offer, that the prices come from Kiwi.com, when they were checked, and that Google's or the airline's can differ.
- Say that a cheap fare often includes no cabin bag and that this answer does not say which bags are included. Point to the offer's page on Kiwi.com.
- Mention any offers left out. If all were unreadable, say so instead of claiming there are no flights.
- Give the Google Flights link to the person to open, with a note beside it: "opens Google Flights, please check the dates there". The undocumented format may leave the trip blank. Never fetch the link.
- For a watch, use uppercase IATA codes and a whole limit above 0 for all travelers together. Confirm the currency if ambiguous. Never put the trip in the watch id.
- Where following the event takes a short name for the person, give the route, the dates and the limit in exactly this form: `CDG-LIS/2030-05-10/2030-05-12:CHF-150`, without the second date for one way.
- A changed limit is a new watch with a new id. Stop the old one.
- Explain that checks run once or twice a day and can miss a short drop. A watch lasts at most 30 days. Start it again for longer.
- Do not book or pay.

## Functions

- `flights::offers::search` — compare Kiwi.com flight offers and give the person a Google Flights link for the trip.
- `flights::prices::watch` — start or refresh a watch with `thing`, `watch_id` and `expires_at`. Keep the filled-in trip for renewal. If already below the limit, tell the person now.
- `flights::prices::watch-status` — read the snapshot, health and untold changes by watch id without searching.
- `flights::prices::unwatch` — stop the watch by id without a final event.
- `flights::prices::on-event` — observe changes for one watch. Never call it.

## Observing events

1. Choose a fresh opaque id and observe before starting the watch. For example, given a registered handler for fare changes, use

```ts
worker.observe(
  {
    function_id: "flights::prices::on-event",
    filters: { "input.watch_id": { $eq: "fare-1" } },
    capture: ["input"],
  },
  "inbox::fare-changed"
);
```

2. Call watch with the same id. If the start fails, remove the observer. If ten trips are active, ask which to stop.
3. On delivery, observe again before ending your turn unless `final_event` is true. Read watch-status. Act once per item `event_id`, including any `untold` items. A fare crossing gives `under_the_limit`. The watch completes with `travel_day` at 00:00 UTC on the departure date.
4. Read `health.last_error` first. A failed check or `hasPrice: false` does not mean there are no flights. Quote a previous fare only with its own `last.askedAt`. After `no_observer`, observe and start again with the same id.
