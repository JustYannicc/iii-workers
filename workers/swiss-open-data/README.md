# swiss-open-data

Switzerland's public data as functions on the engine. The national open-data catalogue is the way in: search it, describe a dataset, read its files as rows. Next to it are typed functions for what an agent reaches for every day: departures, journeys with real-time changes, fares and disruptions on public transport; MeteoSwiss's forecast and warnings; official addresses and federal geodata at a point; public and school holidays by canton; and when the bins are collected. Events tell observers of a new warning for a place and a new disruption on a line, and of checks that stop working. Everything it reads is open data. It needs no account or key and holds none.

**iii's stock workers.** Every request goes out through iii's [`web`](https://github.com/iii-hq/workers/tree/main/web) worker (`web::fetch`), whose address guard checks every hop, redirects included. No stock worker or registry entry covers transit, weather, geodata, holidays or open-data catalogues, so these functions are this worker's own. transport.opendata.ch also runs an MCP server that can be added through iii's [`mcp-client`](https://github.com/iii-hq/workers/tree/main/mcp-client) with no key. Its four tools answer in prose without ids or numbers and have no fares, trips or disruptions, so the typed functions here use its JSON API ([docs/mcp-servers.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/mcp-servers.md)). Google's weather is `google-maps::weather::current`; this worker's is MeteoSwiss's.

## Install

```sh
iii call compose::add worker=swiss-open-data
```

It needs iii's `web`, `state` and `cron` workers on the engine.

## Quickstart

```sh
iii call swiss-open-data::transit::departures station=Bern limit=3
# { "station": { "id": "8507000", "name": "Bern", … }, "departures": [ { "line": { "name": "IC 1", "direction": "Genève-Aéroport", … },
#   "at": { "departure": "2026-12-11T08:34:00+01:00", "platform": "7", "delay_minutes": 1, … }, "occupancy_second": "low", … } ] }

iii call swiss-open-data::transit::journeys from=Bern to=Lausanne limit=1
iii call swiss-open-data::transit::fare from=Bern to=Lausanne departure=2026-12-11T08:34:00+01:00
# { "currency": "CHF", "product": "Streckenbillett", "first": { … }, "second": { "full": …, "half_fare": … }, … }

iii call swiss-open-data::datasets::search query=Luftqualität limit=3
```

## Configuration

Entry `default-swiss-open-data` in the default Compose namespace (`swiss-open-data` when started directly), changed with `configuration::set` while the worker runs.

| Setting | Default | What it does |
| --- | --- | --- |
| `language` | `en` | The language of names and texts where a source has several (`de`, `fr`, `it`, `en`). A call's own `language` wins |
| `client_name` | `iii-swiss-open-data/0.1` | What the public services see in the User-Agent: what this software is |
| `contact` | empty | How a service's operator can reach whoever runs the worker (an email address or a page), added to the User-Agent. Empty sends none |
| `requests_per_host` | `4` | How many requests may be open to one service at once; the rest wait |
| `cache_megabytes` | `64` | How much memory answers kept for reuse may take; the least recently used go first |
| `most_rows` | `500` | The most rows `swiss-open-data::datasets::fetch` returns in one call |
| `most_download_megabytes` | `20` | The largest file `swiss-open-data::datasets::fetch` downloads |
| `watch_disruptions_minutes` | `5` | How often SBB's disruptions are checked for `swiss-open-data::on-disruption` while something observes it; `0` stops it |
| `watch_warnings_minutes` | `30` | How often MeteoSwiss's warnings are checked for `swiss-open-data::on-warning` while something observes it; `0` stops it. Each check downloads a list of about 2 MB and each new warning (44 KB); every six hours, and whenever the list doesn't do, the whole Swiss feed, 9 to 22 MB seen. An engine that ran the worker while `0` was the default keeps that `0`, until somebody changes it |

The two sizes are in MiB (1,048,576 bytes). Checks run on the engine's cron every five minutes, so a watch interval is rounded up to the next multiple of five. Every answer comes through `web::fetch`, which cuts a body at its `max_response_bytes`: 5 MiB as shipped. The whole warnings feed is about 9 MB, and was 22 MB on the stormy 1 January 2027, so `swiss-open-data::weather::warnings` and its event need that setting of the `web` entry raised to 40 MiB, the most this worker reads (`configuration::set` with `{"id":"default-web","value":{"max_response_bytes":41943040}}`; the entry is `web` where that worker was started directly); below the feed's size they fail with `UnexpectedAnswer` naming that limit. The same limit caps `swiss-open-data::datasets::fetch` below `most_download_megabytes`, and its `TooLarge` says which limit stopped it.

## What it covers

| Through an open API    | Through another route | Not possible |
| ---------------------- | --------------------- | ------------ |
| 16 functions, 3 events | 0                     | 0            |

| Capability | Function | Source |
| --- | --- | --- |
| Search the national catalogue by words, publisher and format | `swiss-open-data::datasets::search` | opendata.swiss (CKAN, DCAT-AP CH) |
| One dataset: what it holds, publisher, licence, how often it changes, its files | `swiss-open-data::datasets::get` | opendata.swiss |
| One CSV, JSON or GeoJSON file of a dataset as rows, filtered and paged | `swiss-open-data::datasets::fetch` | the publisher's own server |
| Stops by name, or nearest a point | `swiss-open-data::transit::stations` | transport.opendata.ch |
| A station's departure or arrival board, real time | `swiss-open-data::transit::departures` | transport.opendata.ch |
| A to B, with via, arrive-by, modes, real-time delays and occupancy | `swiss-open-data::transit::journeys` | transport.opendata.ch |
| Every stop of one run | `swiss-open-data::transit::trip` | transport.opendata.ch |
| A journey's single ticket, both classes, full and Half Fare | `swiss-open-data::transit::fare` | transport.opendata.ch (NOVA) |
| Interruptions, replacement buses and works on the railway, as far as SBB's open list has them; when nothing was added for more than three days, it says that it doesn't know | `swiss-open-data::transit::disruptions` | SBB, data.sbb.ch |
| Daily forecast for a postcode or point, from the station that fits it best by distance and height; `caution` says when even that one lies much higher, lower or further away | `swiss-open-data::weather::forecast` | MeteoSwiss open data |
| Official warnings in force or announced at a postcode or point, or everywhere (then without their long texts, and `left_out` counts what one answer doesn't hold) | `swiss-open-data::weather::warnings` | MeteoSwiss, in CAP through MeteoAlarm |
| Official building addresses with building id and municipality | `swiss-open-data::addresses::search` | geo.admin.ch, federal address register |
| Find a federal geodata layer (noise, solar, hazards, zoning, …) | `swiss-open-data::geo::layers` | geo.admin.ch |
| What those layers say at a point | `swiss-open-data::geo::identify` | geo.admin.ch |
| Public or school holidays, nationwide or by canton | `swiss-open-data::holidays::list` | OpenHolidays API |
| Collection days at a postcode, by kind; `next_from` says where to go on when they are too many for one answer | `swiss-open-data::waste::collections` | OpenERZ (about 240 municipalities) |
| Told of a new warning for a place (event) | `swiss-open-data::on-warning`, with the postcodes it covers | MeteoSwiss, in CAP through MeteoAlarm |
| Told once when new warnings or disruptions can't be told any more, and once when they can again (event) | `swiss-open-data::on-check-state`, with the event it is about | the worker's own checks |
| Told of a new disruption on a line (event) | `swiss-open-data::on-disruption`, with the lines it names | SBB, data.sbb.ch |

Every function changes nothing and reads only public data.

A list that is cut says so. `more` says whether others fit (departures, stops, addresses, layers, features at a point); a departure board goes on from `next_at`, journeys on `next_page` and `previous_page`, bin days from `next_from`, disruptions and datasets with `offset` up to `total`, and warnings count in `left_out` what isn't there.

Failures say whose they are. `SourceUnavailable` means the service did not answer or asked to slow down; asking later may work. `SourceRefused` means it, or `web::fetch`'s guard, said no; `UnexpectedAnswer` that its answer changed shape or was too large. `NotFound` means nothing is known under what was given. `NotPublished` means nobody publishes this as open data for that place, and the failure says what is covered. `TooLarge` and `UnreadableFormat` come only from `swiss-open-data::datasets::fetch`.

## Events

`swiss-open-data::on-warning` is raised once for each new MeteoSwiss warning region, with `postcodes`: every postcode whose centre lies in it. `swiss-open-data::on-disruption` is raised once for each new notice in SBB's rail traffic information, with `lines`: the lines it names as affected. SBB's list can stand still for weeks, and then nothing is raised, whatever happens on the railway; `swiss-open-data::transit::disruptions` says in `unknown` whether it does now. `swiss-open-data::on-check-state` is raised once when one of these two can't be raised any more, and once when it can again, with `watches`: which one. Without it a check that fails looks like fine weather, so observe it beside the other, with a filter on `input.watches`. It comes when checks have failed for half an hour and the last one that worked is an hour old, whatever the reason (the service is away, its answer is too large), and for disruptions at once when SBB's list stands still. Its `text` is neither a warning nor an all-clear; `event_id` is the same for a repeat. Observe one with a filter on what matters, `{ "input.postcodes": { "$any": { "$eq": "3011" } } }` or `{ "input.lines": { "$any": { "$eq": "S12" } } }`. What was raised is kept in iii's `state` (scope `swiss-open-data`), so a restart does not raise it again. The first check after a watch is turned on only remembers what is already there, and turning a watch off forgets, so turning it on again does the same. While nothing observes an event its check doesn't run, and after an hour of that it is forgotten too: an observer that was away for a restart is told of what came meanwhile, a new one only of what comes after its first check, within five minutes or the watch's interval. An item is remembered only once its event was raised: one whose event could not be raised is tried at the next check, so an event is raised at least once, and rarely twice.

## What Switzerland publishes, and under which standards

| Area | Where | Standard | Here |
| --- | --- | --- | --- |
| Every public dataset: Confederation, cantons, cities, SBB | opendata.swiss | DCAT-AP CH over CKAN | `swiss-open-data::datasets::*` |
| Timetable, real time, journey planning | opentransportdata.swiss | GTFS, GTFS-RT, OJP 2.0, SIRI, HRDF, NeTEx | through transport.opendata.ch, which needs no key |
| Disruptions on the railway | data.sbb.ch | Opendatasoft Explore API | `swiss-open-data::transit::disruptions` |
| Disruptions on all public transport | opentransportdata.swiss | SIRI-SX / VDV 736 | not yet: needs a free key |
| Federal geodata | geo.admin.ch, data.geo.admin.ch | OGC WMS/WMTS, STAC, ESRI-style REST | `swiss-open-data::geo::*`, `swiss-open-data::addresses::search` |
| Weather, climate, pollen, radar | MeteoSwiss on data.geo.admin.ch | STAC, CSV | `swiss-open-data::weather::forecast`; the rest through `swiss-open-data::datasets::*` |
| Weather warnings | MeteoSwiss through MeteoAlarm | CAP 1.2 | `swiss-open-data::weather::warnings` |
| Statistics | Federal Statistical Office | PxWeb, SDMX, LINDAS (SPARQL) | through `swiss-open-data::datasets::*` (its datasets are in the catalogue) |
| Holidays | OpenHolidays (open data, by canton and district) | OpenAPI | `swiss-open-data::holidays::list` |
| Waste collection | municipalities, gathered by OpenERZ | OpenAPI | `swiss-open-data::waste::collections` |

## A new dataset as a function

The catalogue functions read any dataset already. When one is used every day, give it a typed function. It takes a contract and a handler, about thirty lines.

1. **Contract** in `src/contracts/`: input with the filters people use, output with the fields you stand behind, `readOnly: true`.
2. **Handler**: for a dataset on an Opendatasoft portal (SBB, Basel-Stadt and several cantons use one), call `records({ portal, dataset, where, orderBy, limit, fresh }, RowSchema)` from `src/records.ts`; the portal filters and pages. For any other file, call `Sources.download` and `csvRows` or `jsonRows`. `fresh` says how long an answer may be reused.
3. Add it to `src/functions.ts`, `iii-permissions.yaml`, the skill and this table; test it against a stand-in (`tests/stand-in.ts`).

`swiss-open-data::transit::disruptions` is built this way and can serve as the example.

## Being a good client

Every request goes out through `web::fetch`, with the `client_name` User-Agent and the `contact` when one is set. Pricing a journey is a `POST`: where `web::fetch` is kept to reads and refuses it as `read_only`, it goes through that worker's `web::send`. At most `requests_per_host` requests are open to one service at a time. Answers are reused while fresh: 30 seconds for departures and journeys, 2 minutes for disruptions, 5 minutes for warnings, an hour for forecasts and the catalogue, a day for stops and addresses. A failure is never reused. Kept answers take at most `cache_megabytes`.

What each service publishes about its limits, and how the worker stays inside them:

| Service | Published limit | Here |
| --- | --- | --- |
| transport.opendata.ch | No fixed quota; "an application that asks the same question every few seconds will be throttled". `/fare` has a small quota per minute and per day and answers 503 when it is used up | Answers reused for 30 seconds, fares for an hour; a 503 is `SourceUnavailable`, never retried at once |
| data.sbb.ch (Opendatasoft) | 6,000 anonymous requests a day (its `X-RateLimit-*` headers) | Watching disruptions every 5 minutes is 288 a day; answers reused for 2 minutes |
| opendata.swiss, geo.admin.ch, data.geo.admin.ch, OpenHolidays, OpenERZ | None announced in their answers or docs checked | Answers reused for an hour to a day |
| feeds.meteoalarm.org | None announced; no compression or conditional requests | The short list (about 2 MB) first, then up to 60 warnings on their own (44 KB each, reused for an hour); the whole feed (9 to 22 MB seen) for more than that, for level 1, when the list is empty, unreadable or in another form, and by the watch every six hours. Both reused for 5 minutes; watching every 30 minutes is 48 requests a day and the new warnings, and none while nothing observes the event |

transport.opendata.ch asks callers to credit "Timetable data: opentransportdata.swiss"; MeteoSwiss data is CC BY 4.0; MeteoAlarm's terms ask for the source to be named. Anything built on this worker that shows the data should do that.

`swiss-open-data::datasets::fetch` downloads only links the catalogue gives for a dataset, never an address a caller types. Before asking `web::fetch`, it refuses a link whose name or address is the machine itself, its network or the tailnet (`localhost`, private and carrier-grade NAT ranges, `.local`, `.internal`, `.ts.net`), and one whose name resolves to such an address. `web::fetch` then checks every hop, redirects included; its `allow_loopback` setting should be `false` on a server, as its README says, or a redirect to the machine itself gets through.

## Permissions

Every function only reads public data, so agents may call all of them without approval (`iii-permissions.yaml`). Denied: `swiss-open-data::on-config-change` (only the configuration worker runs it). The three events are private: only the worker raises them, and a chat may observe them. The watch job (the worker's name, then ::watch) is registered by `iii-effect-adapters`' schedule rather than by a contract here, so `iii-permissions.yaml` cannot name it. Deny it with the [`agent-guard`](https://github.com/JustYannicc/iii-workers/tree/main/workers/agent-guard) worker on the engine: add the line swiss-open-data::watch (as it is, without quotes) to the `deny` setting of its entry `agent-guard`, keeping the defaults already there. Only the engine's cron needs to call it.

## Observability

Each call is one wide event: the business key (station, from and to, postcode, dataset) and what was found (counts, the forecast run, the station used). The data is public, but what is asked can say where a person lives and travels (a home postcode, a journey's start), so the worker sets `III_DISABLE_TRACE_PAYLOADS=1` and keeps inputs and outputs out of the engine's traces.
