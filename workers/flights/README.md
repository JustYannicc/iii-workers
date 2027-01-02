# flights

Find one-way or return flights on Kiwi.com, cheapest first. Each offer includes local times, airports, stops, duration, airlines, flight numbers and a Kiwi.com link. One Google Flights link lets you compare the trip yourself.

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

In Compose the default configuration id is `default-flights` in the `default` namespace or `<namespace>-flights` elsewhere. An explicit `config_name` replaces it. Outside Compose the id defaults to `flights`. Changes apply to the next search.

| Setting | Default | What it does |
| --- | --- | --- |
| `currency` | `CHF` | Three-letter fare currency for both searches unless the call specifies one |
| `language` | `en` | Two-letter language code for the Google Flights link |
| `country` | `CH` | Two-letter country code for the Google Flights link |

### Searching only while Kiwi's tools are the ones you read

Kiwi.com writes the names, descriptions and schemas of its tools and can change them at any time. To have searches stop when it does, read them once, take the `sha256` that `flights::kiwi::tools` answers and start the worker with it in the environment variable `FLIGHTS_KIWI_TOOLS_SHA256`. It is no setting, since any caller of `configuration::set` can change one.

The worker then compares before every search, so nothing goes to Kiwi.com after a change, and once an hour, in a run that fails when something changed. Without the variable nothing is compared.

The checksum is the SHA-256 of one JSON array without spaces, sorted by `function_id`, with every object's keys sorted. It has `function_id`, `description`, `metadata`, `request_schema` and `response_schema` of every function under `mcp::kiwi::`, as `engine::functions::info` gives them. Another version of mcp-client can describe the same tools differently, so compare again after updating it.

An installation can add metadata of its own to every tool, different on each engine. Name it in `FLIGHTS_KIWI_TOOLS_OWN_METADATA`, as keys joined by dots and several with commas between, and the comparison leaves it out. It does so only where the value is 64 hexadecimal digits, so no text can change unnoticed there.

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

`FlightSearchFailed` gives a reason and advice. Fix the dates for `invalid_date`, `past_date` or `return_before_departure`. For `setup`, check that mcp-client has approved `kiwi`. `changed` means that Kiwi.com's tools are not the ones that were read. A refusal or missing response gives `unavailable`. A cut-off or unfamiliar response gives `unreadable`.

`flights::kiwi::tools` says whether they are (`state`), with the checksum of what iii shows now.

## Why use this worker

One response from `mcp::kiwi::search-flight` included 29 KB of structured data and 43 KB of text repeating it, with no Google Flights link. This worker checks the offers, keeps only the trip details needed for comparison and adds the link. A price watch could reuse the search. This worker only searches on request.

## Permissions

Agents can search without approval once the server is approved. Only the configuration worker should trigger `flights::on-config-change`, and `flights::kiwi::tools` is for the operator. The worker cannot book or pay.

## Privacy

Kiwi.com receives only the route (including any stop limit), dates, number of adults, cabin and currency through mcp-client. The worker sends nothing to Google. Opening the link shares the encoded search with Google. The worker keeps no trip history, disables trace payloads and logs counts without routes, dates or vendor text.
