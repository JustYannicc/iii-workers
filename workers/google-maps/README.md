# google-maps

What a person does in Google Maps, as functions on the engine. It finds places and what people say about them, turns addresses into points and back, and plans routes. It also says what the weather and air are like at a point. All of that goes through the Google Maps Platform API with an API key linked through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). The rest of Google Maps — a person's saved places, lists, labels, reviews, history and Timeline — lives in their Google account, which a Platform key cannot reach. Those functions already exist under their final names and fail with `NeedsAnotherRoute`, which names the route that will do them. The worker holds no key.

**iii's stock workers.** iii has nothing for maps: no stock worker or registry entry covers places, geocoding, directions or location, so this worker is the only layer. The planned routes run on iii's stock `browser` worker.

## Install

```sh
iii call compose::add worker=google-maps worker=connect
```

## Quickstart

[Link a key](#link-a-key) first. These examples can incur charges. Run only the call you need.

```sh
iii call google-maps::places::search query='art museum' near='{"latitude":48.86,"longitude":2.34}'
# { "places": [ { "id": "ChIJ…", "name": "Musée du Louvre", "address": "Rue de Rivoli, 75001 Paris, France",
#   "location": { "latitude": 48.86, "longitude": 2.338 }, "google_maps_url": "https://maps.google.com/?cid=…", … } ] }

iii call google-maps::routes::compute origin='{"address":"Gare de Lyon"}' destination='{"address":"Lyon"}' mode=TRANSIT
# { "routes": [ { "distance_meters": 124000, "duration_seconds": 3720, "legs": [ … ], "warnings": [] } ],
#   "google_maps_url": "https://www.google.com/maps/dir/?api=1&origin=Gare+de+Lyon&destination=Lyon&travelmode=transit" }
```

## Configuration

Entry `default-google-maps` in the default Compose namespace (`google-maps` when started directly), changed with `configuration::set` while the worker runs. A call's own `language` or `region` wins.

| Setting | Default | What it does |
| --- | --- | --- |
| `language` | `en` | The language of names, addresses, directions and weather. Empty leaves it to Google |
| `matrixTripsMost` | `100` | Most trips one matrix may ask for, origins times destinations, 1 to 250. Google charges for each |
| `region` | empty | The region results lean towards, such as `fr` |
| `units` | `METRIC` | Units of route instructions and weather; numbers in the output are always meters and seconds |

```json
{ "id": "default-google-maps", "value": { "region": "fr" } }
```

### Link a key

1. In Google Cloud, set up a project with billing. Enable **Places API (New)**, **Geocoding API**, **Routes API**, **Weather API** and **Air Quality API**, and create an API key with those five selected under its API restrictions (Google's console wants at least one). Another API can be added to the same key later. Set quotas on the project to cap what calls can cost.
2. In iii's console, open **Connections** and find **Google Maps**. Choose **Connect the saved key** if offered, or **Connect Google Maps** to enter the key once. Keep the key out of chat and commands.

Connect saves the key in the secret store with Connect as its only reader. One account covers all five services in the `google-maps` suite. Each API has its own host and Google checks access to each separately.

The first account is the default. For a different key, choose **Add another Google Maps account**. Pass the account name as `account` to select it for one call. Omit it to use the suite default, which you can change with **Make default** in the account's menu.

### How Connect checks the key

Connect tries the key as you paste it by asking Places for one place's own id, a request Google neither limits nor charges for ([Place Details Essentials, IDs Only](https://developers.google.com/maps/billing-and-pricing/pricing)), and keeps only a key Google accepts. It asks again every few hours, and with **Check now** on the account's row. One key serves all five services, so this one request proves it.

The check needs Places API (New) enabled for the key. While it is not, the account says **Needs attention**, though the other APIs may work. Each of them may still be disabled or restricted by itself.

A bad query, disabled API or permission denial leaves the key's status unchanged. HTTP 400 or 403 alone cannot identify a bad key. Places can reject a key with `API_KEY_INVALID` or an explicit invalid key message. Geocoding can reject it even in HTTP 200, but only when `REQUEST_DENIED` comes with an invalid key message.

If Google rejects the key, choose **Reconnect** on that account in **Connections**. To rotate a working key, choose **Replace key** on its row. The replacement is checked as you paste it and keeps the same account and default selection.

## What a person can do in Google Maps

| Through the API | Through another route         | Not possible |
| --------------- | ----------------------------- | ------------ |
| 17              | 18 (2 work today, 16 planned) | 6            |

**Through the Maps Platform API (17)**, all working:

| Capability | Function |
| --- | --- |
| Search for places by words | `google-maps::places::search` |
| Search along a route: petrol or coffee on the way | `google-maps::places::search` with `along_route` |
| Explore what is nearby by kind: restaurants, petrol, hotels | `google-maps::places::nearby` |
| Suggestions while typing in the search box | `google-maps::places::autocomplete` |
| A place's address, hours, open now, phone, website, price level, local time | `google-maps::places::get` |
| A charging station's chargers or a petrol station's prices | `google-maps::places::get` with `energy` |
| Read a place's rating and reviews | `google-maps::places::reviews` |
| See a place's photos | `google-maps::places::photos` |
| Find where an address is | `google-maps::addresses::geocode` |
| Drop a pin: what is at a point | `google-maps::addresses::reverse` |
| Directions by car, foot, bike, transit or motorbike, with stops, things to avoid, a time to leave, and the lines and stops of a transit trip | `google-maps::routes::compute` |
| Arrive by a time, by public transport | `google-maps::routes::compute` with `arrival_time` |
| Travel time with today's traffic | `google-maps::routes::compute` with `traffic` |
| Toll prices on the way, and the transit fare | `google-maps::routes::compute` with `tolls`; `fare` on transit routes |
| The most fuel-efficient route, by car or motorbike without stops | `google-maps::routes::compute` with `fuel_efficient` |
| Compare times and distances to several places | `google-maps::routes::matrix` |
| Weather and air quality at a place | `google-maps::weather::current`, `google-maps::air-quality::current` |

**Through another route (18).** Two work today through [Maps URLs](https://developers.google.com/maps/documentation/urls/get-started), Google's documented links, which need no key:

| Capability | Function |
| --- | --- |
| Open or share a place or a route in Google Maps | `google_maps_url` on `google-maps::places::*` and `google-maps::routes::compute` |
| See Street View at a point | `google-maps::street-view::link` |

The other 16 depend on the person's own Google account, on what Maps shows only on its own pages, or on answers that are pictures. Each function has its input and output already, and fails with `NeedsAnotherRoute` until its route exists:

| Capability | Function | Planned route |
| --- | --- | --- |
| See saved places and lists | `google-maps::saved::list` | Browser |
| Save a place to a list, or remove it | `google-maps::saved::add`, `google-maps::saved::remove` | Browser |
| Make a list, or share one | `google-maps::lists::create`, `google-maps::lists::share` | Browser |
| Home, Work and labelled places | `google-maps::labels::list`, `google-maps::labels::set` | Browser |
| See your own reviews, photos and edits | `google-maps::contributions::list` | Browser |
| Write or change a review | `google-maps::reviews::write` | Browser |
| Add a photo to a place | `google-maps::photos::upload` | Browser |
| Suggest an edit, report a closed place, add a missing one | `google-maps::places::suggest-edit` | Browser |
| Search and directions history | `google-maps::history::list` | Browser |
| Timeline: where you have been | `google-maps::timeline::read` | Export |
| Popular times: how busy a place is | `google-maps::places::busy-times` | Browser |
| Live departures at a transit stop | `google-maps::transit::departures` | Browser |
| See people who share their location with you | `google-maps::location-sharing::list` | Browser |
| Book a table or appointment from a place's page | `google-maps::places::book` | Browser |
| Arrive by a time when driving, walking or cycling | `google-maps::routes::compute` with `arrival_time` | Browser |
| See the map itself: a picture around a point or a route | `google-maps::maps::image` | Bytes |

What will change something says today what it will be. One that others see or that reaches a business (sharing a list, a review, a photo, an edit, a booking) will ask the person first, and one that changes only their own things (saved places, making a list, labels) will run; until then neither asks nor sends anything. A booking that wants a card, a deposit or a prepayment will be refused. Reviews, photos, edits and bookings take a place's id and the name of a key today: their input will then also take the place's name, held against Google, and as whom the person acts.

- **Browser:** iii's `browser` worker driving google.com/maps behind the same function, so a caller cannot tell the difference. It needs the person's Google account signed in to the browser worker's profile. A person does that once on the machine the browser worker runs on; nothing here signs in.
- **Export:** Timeline is kept only on the person's phone. The Maps app exports it to a file, and the function reads that file.
- **Bytes:** the Maps Static API draws the map with the key, but answers with a PNG, and `connect` carries JSON and text only for now.

**Not possible (6).** These happen on the person's phone, from where the phone is, and no route reaches them. Each still has a function, which fails with `NotPossible`, saying why and what to use instead:

| Capability | Function | Instead |
| --- | --- | --- |
| Turn-by-turn voice navigation | `google-maps::navigation::start` | `google-maps::routes::compute` and its `google_maps_url` |
| Offline maps | `google-maps::offline-maps::download` | The person downloads them in the app |
| Sharing your own live location or trip progress | `google-maps::location::share` | Seeing others' is `google-maps::location-sharing::list` |
| Saving where you parked | `google-maps::parking::save` | `google-maps::saved::add`, once its route exists |
| Live View and Immersive View | `google-maps::live-view::open` | `google-maps::street-view::link` |
| Reporting an incident on the road | `google-maps::incidents::report` | A wrong or closed place is `google-maps::places::suggest-edit` |

## Functions

| Function | Does | Google API |
| --- | --- | --- |
| `google-maps::places::search` | Places matching words, optionally near a point or open now | Text Search (New), Pro |
| `google-maps::places::nearby` | Places of some kinds inside a circle | Nearby Search (New), Pro |
| `google-maps::places::autocomplete` | Search-box suggestions | Autocomplete (New) |
| `google-maps::places::get` | One place in detail | Place Details (New), Enterprise; Enterprise + Atmosphere with `energy` |
| `google-maps::places::reviews` | Rating and up to five reviews | Place Details (New), Enterprise + Atmosphere |
| `google-maps::places::photos` | Photo addresses | Place Details and Place Photos (New) |
| `google-maps::addresses::geocode`, `google-maps::addresses::reverse` | Address to point, point to addresses | Geocoding |
| `google-maps::routes::compute` | A route with distance, time, a Maps link, and steps, tolls and fares when asked | Routes: Essentials; Pro with `traffic`; Enterprise for `TWO_WHEELER`; Pro with `fuel_efficient`; higher with `tolls` |
| `google-maps::routes::matrix` | Times and distances from each origin to each destination | Route Matrix |
| `google-maps::street-view::link` | A Street View link | None |
| `google-maps::weather::current` | Weather now | Weather |
| `google-maps::air-quality::current` | Air quality now | Air Quality |

The 18 planned and 6 not-possible functions are listed above. Places and Routes return only the fields a request names, and the names set the price. So each function names exactly what its output holds, in the `fields` query parameter, which Google takes in place of the `X-Goog-FieldMask` header.

### What a call costs

Google charges the key's project for each call beyond a free amount every month. These are its [list prices](https://developers.google.com/maps/billing-and-pricing/pricing) of December 2026 before volume discounts, rounded; each function's description says its own, so that an agent asks for no more than it needs.

| Call | About |
| --- | --- |
| `google-maps::routes::matrix`, for each trip | $0.005; $0.01 with traffic; $0.015 by motorbike. 100 trips: $0.50 to $1.50 |
| `google-maps::routes::compute` | $0.005 to $0.015 |
| `google-maps::places::search`, `google-maps::places::nearby` | $0.03 |
| `google-maps::places::get` | $0.02; $0.025 with `energy` |
| `google-maps::places::reviews` | $0.025 |
| `google-maps::places::photos`, for each photo | $0.01 |
| `google-maps::addresses::geocode`, `google-maps::addresses::reverse`, `google-maps::air-quality::current` | $0.005 |
| `google-maps::places::autocomplete` | $0.003 |
| `google-maps::weather::current` | $0.00015 |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No default account exists or the name is unknown | Check the account name in Connections or [link a key](#link-a-key) |
| `SignInRequired` | Google rejected the key, the store lost it, or this service was not linked for the account | Check the reason on that account in Connections and reconnect it if needed |
| `ServiceUnavailable` | Google or connect could not be reached, or Geocoding answered `UNKNOWN_ERROR` | Try again later |
| `ServiceRefused` | Google refused: an API not enabled, a key restriction, a quota, a bad argument. Geocoding refuses inside HTTP 200 (`REQUEST_DENIED`, `OVER_QUERY_LIMIT`) | Read its `status` and `code`: Google's status (`PERMISSION_DENIED`, `RESOURCE_EXHAUSTED`, …), or Geocoding's (`REQUEST_DENIED`, `OVER_QUERY_LIMIT`, `OVER_DAILY_LIMIT`, `INVALID_REQUEST`); Google's message is not passed on |
| `UnexpectedAnswer` | Google answered with something this worker cannot read | Report it |
| `NeedsAnotherRoute` | A planned function: the Platform API does not offer it | Tell the person; do it in Google Maps meanwhile |
| `NotPossible` | It happens on the person's phone; no route reaches it | Its `reason` says what to use instead |
| `TooManyTrips` | A matrix of more trips than `matrixTripsMost` allows, or by transit of more than 100. Nothing was sent or charged | Split it, or ask for fewer places |
| `CannotCombine` | A fuel-efficient route asked for on foot, by bike or transit, or with stops | Drop the stops, or ask by car |

## Permissions

Agents may call the functions that only read public map data without approval: places, reviews, photos, addresses, routes, the matrix, Street View, weather, air quality, and the planned popular times, departures and map picture. Maps Platform requests can incur charges on the key's Google Cloud project, so set quotas there. The planned functions that read the person's own data (saved places, labels, contributions, history, Timeline, shared locations) need approval. Every function that would change something refuses for now, and asks nobody. The ones others would notice (`google-maps::lists::share`, `google-maps::reviews::write`, `google-maps::photos::upload`, `google-maps::places::suggest-edit`, `google-maps::places::book`, `google-maps::location::share`, `google-maps::incidents::report`) are marked `sends`: put them in approval-gate's `always_ask` already. Their `::describe` functions are the lines the person will read, and may be called. `google-maps::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id). It carries the place id or the number of results, the travel mode, and for a function that refuses, its id or why.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | The five services of the `google-maps` suite, and how the key is sent |
| `src/settings.ts` | Language, region, units and the most trips per matrix |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts, one file per area; `planned.ts` and `planned-writes.ts` hold those waiting for a route, `impossible.ts` those no route reaches |
| `src/google-places.ts` | Places answers as the worker reads them, and the fields it names |
| `src/google-routes.ts` | Routes answers as the worker reads them, and the fields it names |
| `src/places.ts`, `src/place-media.ts` | Places handlers: search, nearby, suggestions, details; reviews and photos |
| `src/geocoding.ts`, `src/routes.ts`, `src/links.ts`, `src/conditions.ts` | Addresses; routes and the matrix; Maps links; weather and air quality |
| `src/planned.ts`, `src/impossible.ts` | The handlers that refuse with their route, or with why it cannot be done |
| `src/refused-lines.ts`, `src/words.ts`, `src/takes.ts`, `src/asks.ts` | The lines the person approving reads, how they fit, and refusing a field a write does not take |
| `tests/` | The handlers against a stand-in for connect |
