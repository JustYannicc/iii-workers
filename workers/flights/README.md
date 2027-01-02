# flights

Find one-way or return flights on Kiwi.com, cheapest first, or watch a fare for a drop below a limit. Each offer includes local times, airports, stops, duration, airlines, flight numbers and a Kiwi.com link. One Google Flights link lets you compare the trip yourself.

## Install

Run iii's [mcp-client](https://github.com/iii-hq/workers/tree/main/mcp-client) on the same engine. Add this entry to its configuration and approve the server named `kiwi` on the MCP client page. No sign-in or key is needed.

```json
{ "mcpServers": { "kiwi": { "type": "http", "url": "https://mcp.kiwi.com" } } }
```

After `pnpm install` at the repository root, pack the worker and start it on the scratch engine.

```sh
bundle="$(pnpm pack-worker flights)"
dir="$(mktemp -d)"
mkdir "$dir/flights"
tar -xzf "$bundle" -C "$dir/flights"
pnpm engine --with "$dir/flights"
```

## Quickstart

Choose future dates. Omit `returns` for one way.

```sh
pnpm call flights::offers::search '{"from":"CDG","to":"LIS","departs":"2030-05-10","returns":"2030-05-12","maxStops":0}'
```

Kiwi.com sets the prices. Google or the airline may show different fares. Flights on different airlines may be separate tickets. Kiwi's search result does not say whether they are.

## Configuration

In Compose the default configuration id is `default-flights` in the `default` namespace or `<namespace>-flights` elsewhere. An explicit `config_name` replaces it. Outside Compose the id defaults to `flights`. A watch keeps the currency it started with. Changes to the interval apply to running watches too.

| Setting | Default | What it does |
| --- | --- | --- |
| `checkEveryHours` | 12 | Hours between price checks, at least 12 or 0 to stop checks |
| `currency` | `CHF` | Three-letter fare currency for both searches unless the call specifies one |
| `language` | `en` | Two-letter language code for the Google Flights link |
| `country` | `CH` | Two-letter country code for the Google Flights link |

## Functions

`flights::offers::search` takes `from` and `to` as IATA codes, cities or airport names, with letters, spaces, hyphens, dots and apostrophes only. Give `departs` and optional `returns` as YYYY-MM-DD. Today is determined in UTC. Return on the same day or later.

- `adults` defaults to 1 and goes up to 9.
- `cabin` takes `economy` (default), `premium economy`, `business` or `first`.
- `maxStops` applies in each direction. Use 0 for nonstop or omit it for any number of stops.
- `currency` overrides the setting for one search.
- `limit` defaults to 10 and accepts 1 to 20.

The answer gives `source`, `askedAt` in UTC, `offers` and Kiwi's `total`. Each offer has a price and currency, `outbound`, optional `inbound`, `bookingUrl` and a `ticketWarning` for mixed airlines. The price is for all travelers together and often includes no cabin bag. The answer does not say which bags are included, so check the offer's page on Kiwi.com. The times are local to each airport. Each direction lists its flight segments in order.

When `omitted` is true, `unreadable` counts offers that failed validation and `limited` counts readable offers beyond the limit. Read `notices` for details. Only a total of zero means Kiwi found no offers.

The worker builds `googleFlightsUrl` locally. The link is for a person to open. Its format is undocumented and may open without the trip filled in. For a city or airport name the link uses the cheapest readable offer's outbound airports, so it can narrow a multi-airport city. Without a code or readable offer, the answer explains why the link is missing.

`FlightSearchFailed` gives a reason and advice. Fix the dates for `invalid_date`, `past_date` or `return_before_departure`. For `setup`, check that mcp-client has approved `kiwi`. A refusal or missing response gives `unavailable`. A cut-off or unfamiliar response gives `unreadable`.

### Watch a price

Observe `flights::prices::on-event` first, filtered on `input.watch_id` with an opaque id you choose. Then call `flights::prices::watch` with the same id, an expiry up to 30 days ahead and the trip. For example, with future dates and a suitable expiry, the input is

```json
{
  "watch_id": "fare-1",
  "expires_at": "2030-05-10T12:00:00Z",
  "thing": {
    "from": "CDG",
    "to": "LIS",
    "departs": "2030-05-10",
    "returns": "2030-05-12",
    "under": 150,
    "currency": "CHF"
  }
}
```

Use three uppercase IATA letters per airport. The same rules for adults, cabin, stops and return dates apply as for search. The limit is a whole number above 0 and covers all travelers together. Another limit is another watch with an id of its own. The answer includes the filled-in `thing` and the current `snapshot`. If the fare is already below the limit, the answer tells you and no alert follows for it.

`flights::prices::watch-status` takes the watch id and reads the snapshot without asking Kiwi. Check `health.last_error` for downtime or a missing server. A failed first search can't start a watch. In the snapshot, `askedAt` dates the latest successful search in UTC. When `hasPrice` is false, that search had no readable fare. If present, `last` keeps the last readable total, airlines, local departure and arrival times, Kiwi link, `isUnder` and its own `askedAt`. Recheck a fare before relying on it.

Up to ten different trips can be active. Watches with the same airports, dates, party, cabin, stop limit and currency share searches across chats and limits. The first search counts. Watches check once or twice a day, never more, even after an error or restart, so a short drop can be missed. A chat following a fare longer than 30 days must start the watch again. A watch also stops after an hour without an observer. Stop it yourself with `flights::prices::unwatch` and its watch id.

## Events

Observe `flights::prices::on-event` and handle each item once by `event_id`. Delivery can repeat. Read details with `flights::prices::watch-status`. The event snapshot carries only the `travelDay` flag. A final event can have no items when only the watch ended.

- `under_the_limit` — The cheapest readable fare is below the limit for the first time or after a check at or above it.
- `travel_day` — The departure day has begun in UTC, so the watch is complete.

A check with no readable offer neither triggers nor resets the alert. The first check at or after 00:00 UTC on the departure date ends the watch without asking Kiwi.

Eight consecutive checks that failed end the watch with `final_event: true` and `stopped_because: "unreadable"`: a refusal, a missing or unapproved server, an unreadable answer or a broken connection, which mcp-client does not tell from a refusal. A timeout appears in health without counting toward the eight. So does a failure that was counted already. A successful check clears the failure count.

## Why use this worker

One response from `mcp::kiwi::search-flight` included 29 KB of structured data and 43 KB of text repeating it, with no Google Flights link. This worker checks the offers, keeps only the trip details needed for comparison and adds the link.

## Permissions

Agents can search without approval once the server is approved. Watch and unwatch use the default policy. The worker runs `flights::prices::watch-look` itself. Only the configuration worker should trigger `flights::on-config-change`. The worker cannot book or pay.

## Privacy

Kiwi.com receives only the route (including any stop limit), dates, number of adults, cabin and currency through mcp-client. The worker sends nothing to Google. Opening the link shares the encoded search with Google. One-off searches keep no trip history. The worker disables trace payloads and logs counts without routes, dates or vendor text. A watch stores the trip and snapshot in iii's state until a week after it ends. Restrict access to state and watch answers accordingly. The worker keeps the last search attempt per trip separately in private state, replacing it on the next search and clearing old entries on new starts. Use the worker name `flights` and persistent state so reservations survive restarts. The limit never goes to Kiwi.
