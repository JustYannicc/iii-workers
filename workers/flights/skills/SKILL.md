---
name: flights
description: >-
  Find one-way or return flights when someone wants to compare fares, schedules and stops or open the trip in Google Flights.
---

# flights

Searches Kiwi.com through the approved `kiwi` server in mcp-client. It gives the cheapest offers first, with local times, flight numbers and links.

## When to Use

- Someone wants flights between two cities or airports on specific dates.
- Someone wants to compare nonstop and connecting options or change cabin or party size.

## Boundaries

- Resolve relative dates using the person's calendar before searching. Ask if the dates are ambiguous.
- For each offer give the price with its currency, the airlines, the local times and the stops, and mark one with a `ticketWarning` as possibly separate tickets.
- Say once, not for each offer, that the prices come from Kiwi.com, when they were checked, and that Google's or the airline's can differ.
- Say that a cheap fare often includes no cabin bag and that this answer does not say which bags are included. Point to the offer's page on Kiwi.com.
- Mention any offers left out. If all were unreadable, say so instead of claiming there are no flights.
- Give the Google Flights link to the person to open, with a note beside it: "opens Google Flights, please check the dates there". The undocumented format may leave the trip blank. Never fetch the link.
- Search only. Do not book or pay.

## Functions

- `flights::offers::search` — compare Kiwi.com flight offers and give the person a Google Flights link for the trip.
- `flights::kiwi::tools` — for the operator: whether Kiwi.com's tools are still the ones that were read.
