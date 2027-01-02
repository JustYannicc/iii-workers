---
name: swiss-open-data
description: >-
  Switzerland's public data with no account. Use it to answer questions about Swiss public transport (departures, journeys with real-time delays, fares, disruptions), MeteoSwiss weather and warnings, official addresses and geodata at a point, holidays by canton, waste collection days, or to find and read any dataset of opendata.swiss.
---

# swiss-open-data

Reads Switzerland's open data: the national catalogue opendata.swiss (federal offices, cantons, cities, SBB), the national timetable with real time, MeteoSwiss, the federal geoportal, holidays and municipal waste calendars. Times are Swiss local time unless they carry an offset. Station names can be written as people say them; when one is ambiguous, look it up with `swiss-open-data::transit::stations` and pass the exact name or id.

## When to Use

- "When does the next train to Bern leave?", "How do I get from A to B by 9?", "Is the S12 running?" — the transit functions.
- "What does a ticket cost?" — `swiss-open-data::transit::fare` after `swiss-open-data::transit::journeys`, with the journey's `departure`.
- "Will it rain in Bern this weekend?", "Any weather warnings here?" — the weather functions, by postcode or point.
- "Which building is at this address?", "How suitable is this roof for solar?", "Is this plot in a flood zone?" — `swiss-open-data::addresses::search`, then `swiss-open-data::geo::layers` and `swiss-open-data::geo::identify`.
- "Is Monday a holiday in Bern?", "When are the school holidays?" — `swiss-open-data::holidays::list`.
- "When is paper collected at 9500?" — `swiss-open-data::waste::collections`.
- Anything else the Swiss public sector publishes (statistics, environment, energy, city data): `swiss-open-data::datasets::search`, `swiss-open-data::datasets::get`, `swiss-open-data::datasets::fetch`.

## Boundaries

- Public data only: nothing about a person's own tickets, travelcards or accounts.
- Places and routes worldwide, and Google's weather, are `google-maps`'s; this worker covers Switzerland from Swiss sources.
- Transit covers Switzerland and its border stations; journeys abroad end at the border.
- The forecast is daily, from the MeteoSwiss station that fits the place best by distance and height; the answer names it. When `caution` isn't `null`, say it along with the numbers.
- A warning can hold only above or below a height (`above_meters`, `below_meters`): say so, and compare it with where the person is.
- `swiss-open-data::weather::warnings` without a place leaves out the long texts, and `left_out` counts what one answer doesn't hold: never say that these are all while it has entries.
- `swiss-open-data::datasets::fetch` reads CSV, JSON and GeoJSON from the catalogue's own links, up to a size limit; other formats come back as their link to use elsewhere.
- Lists are cut at `limit` and say so: `more` is `true`, or `total` is higher than what came. Never call such a list complete. Read a departure board on with `next_at` as `at`, journeys with `next_page` or `previous_page` as `page`, disruptions with `offset`; for the others ask more exactly or with a larger `limit`.
- Waste calendars exist only where a municipality publishes one; elsewhere the call fails with `NotPublished`. When `next_from` isn't `null`, the days go on: ask again with it as `from`.
- Journeys don't tell whether a train is cancelled: `cancelled` is `null` there, which means not known, never "no". Look at the departures of the station where the train is boarded.
- `swiss-open-data::transit::disruptions` reads SBB's open list, which can stand still for weeks. Then `unknown` says since when and `disruptions` is `null`: pass it on as "I don't know", never as "none". `swiss-open-data::transit::departures` shows cancellations and delays as they happen.
- `SourceUnavailable` means a public service is busy or down: try again later rather than at once.

## Functions

- `swiss-open-data::datasets::search` — find datasets by words, publisher (`kanton-basel-stadt`, `sbb`, …) and format
- `swiss-open-data::datasets::get` — one dataset's description, licence, update frequency and files
- `swiss-open-data::datasets::fetch` — one file of a dataset as rows, filtered with `where`, paged with `offset`
- `swiss-open-data::transit::stations` — stops by name, or nearest a point
- `swiss-open-data::transit::departures` — a station's departure or arrival board with delays and platforms
- `swiss-open-data::transit::journeys` — journeys from A to B, with `via`, `at`, `arrive_by` and `modes`
- `swiss-open-data::transit::trip` — every stop of one run, from a leg's or departure's `trip`
- `swiss-open-data::transit::fare` — a journey's ticket price, first and second class, with and without Half Fare
- `swiss-open-data::transit::disruptions` — railway disruptions and works, by line or place
- `swiss-open-data::weather::forecast` — daily low, high, rain and symbol for a postcode or point
- `swiss-open-data::weather::warnings` — official warnings in force or announced at a postcode or point, or everywhere
- `swiss-open-data::addresses::search` — official addresses with building id (EGID) and municipality number
- `swiss-open-data::geo::layers` — find a federal geodata layer by subject
- `swiss-open-data::geo::identify` — what given layers say at a point
- `swiss-open-data::holidays::list` — public or school holidays, nationwide or for a canton
- `swiss-open-data::waste::collections` — collection days at a postcode, by kind
- `swiss-open-data::on-warning` — event: a new MeteoSwiss warning, with the postcodes it covers
- `swiss-open-data::on-check-state` — event: new warnings or disruptions can't be told any more, or can again
- `swiss-open-data::on-disruption` — event: a new SBB disruption notice, with the lines it names

## Observing events

`swiss-open-data::on-warning` is raised once for each new MeteoSwiss warning region, with `postcodes` (every postcode whose centre lies in it), `level` (1 to 5) and the warning's text. `swiss-open-data::on-disruption` is raised once for each new notice in SBB's rail traffic information, with `lines` (such as `S12`, `IC5`); while SBB's list stands still it is never raised, so before promising to tell someone of disruptions, check `unknown` in `swiss-open-data::transit::disruptions`. Observe them to tell a person about weather or a train they care about without polling; observing one starts its checks, as often as `watch_warnings_minutes` or `watch_disruptions_minutes` says, and `0` there means it is never raised. Whenever you observe one of them for a person, observe `swiss-open-data::on-check-state` too, with the filter `{ "input.watches": { "$eq": "swiss-open-data::on-warning" } }` (or `swiss-open-data::on-disruption`), and pass its `text` on: it is raised once when the checks stop working and once when they work again, and without it silence looks like good news. It is no warning and no all-clear. Do not observe them to answer a question now: call `swiss-open-data::weather::warnings` or `swiss-open-data::transit::disruptions` instead.

Register a target function, then observe the event with a filter. A list field matches with `$any`:

```ts
worker.registerFunction("myapp::on-swiss-warning", async ({ input }) => {
  await notify(`${input.headline} (${input.area}), level ${input.level}`);
  return null;
});
worker.observe(
  {
    function_id: "swiss-open-data::on-warning",
    filters: {
      "input.postcodes": { $any: { $eq: "3011" } },
      "input.level": { $gte: 3 },
    },
  },
  "myapp::on-swiss-warning"
);
```
