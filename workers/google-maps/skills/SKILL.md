---
name: google-maps
description: >-
  Finds places, their reviews and photos, turns addresses into points and back, plans routes and compares travel times, and says what the weather and air are like at a place, with a Google Maps Platform key linked through connect. Use it when a person asks where something is, what is near, how to get somewhere or how long it takes.
---

# google-maps

In **Connections**, the person links one key under **Google Maps** for all five services. The Google Cloud project needs billing. Enable Places API (New), Geocoding API, Routes API, Weather API and Air Quality API and restrict the key to those APIs. Keep keys out of chat and commands. Pass the account name as `account` for a specific key or omit it for the suite default. The person can change the default with **Make default** in the account's menu.

Maps Platform requests can incur charges, which each function's description gives roughly: a matrix costs by the trip, 100 trips $0.50 to $1.50, and photos by the photo. Ask for what the question needs. Never make one just to test a key: Connect checks each key itself with a request Google does not charge for, and **Check now** on the account's row in **Connections** makes one at once. A check that went through confirms that account's key only. Other APIs may still be disabled or restricted.

A key cannot reach a person's own Maps data (saved places, lists, labels, their reviews, history, Timeline). Those functions fail with `NeedsAnotherRoute`. Tell the person which route is needed.

## When to Use

- A person asks for a place by name or kind: `google-maps::places::search`, or `google-maps::places::nearby` for kinds around a point.
- A person types part of a name and wants it completed: `google-maps::places::autocomplete`.
- A person asks whether a place is open, how it is rated, what people say, or what it looks like: `google-maps::places::get`, `google-maps::places::reviews`, `google-maps::places::photos`.
- You have an address and need a point, or a point and need the address: `google-maps::addresses::geocode` or `google-maps::addresses::reverse`.
- A person asks how to get somewhere or how long it takes: `google-maps::routes::compute`. Set `traffic` for today's traffic, `tolls` for toll prices. Hand them `google_maps_url` to follow it. Arriving by a time works by transit only; for other modes it fails with `NeedsAnotherRoute`.
- A person wants the closest of several places, or who lives nearest: `google-maps::routes::matrix`.
- A person asks about the weather or air somewhere: `google-maps::weather::current`, `google-maps::air-quality::current`, with a point from geocoding.
- On `AccountNotFound`, check the account name or ask the person to link a key in **Connections**.
- On `SignInRequired`, direct the person to the affected account in **Connections**. If Google rejected the key, ask them to choose **Reconnect** there.

## Boundaries

- Saved places, lists, labels, a person's own reviews and photos, history, Timeline, popular times, live departures, location sharing, bookings and a picture of the map are planned functions. They fail with `NeedsAnotherRoute` until a browser or export route exists. The ones others would see (`google-maps::lists::share`, `google-maps::reviews::write`, `google-maps::photos::upload`, `google-maps::places::suggest-edit`, `google-maps::places::book`) will ask the person then.
- Navigation, offline maps, sharing one's own location, saving parking, Live View and road incident reports happen on the person's phone: their functions always fail with `NotPossible`, whose `reason` says what to use instead. Give directions and the Maps link.
- Search results with `near` lean towards the point; `google-maps::places::nearby` stays inside the circle. When `possibly_more` is true the list filled up. Try a smaller circle or fewer kinds. There is no next page.
- For `google-maps::places::photos`, raise `limit` up to ten to include the `cut_off` photos. Each costs a call. Count `unreadable` names separately. When `possibly_more` is true, Google listed its maximum of ten and may have more it cannot show.
- Reviews are at most five per place: that is all Google's API gives.
- On `ServiceRefused`, check `status` and `code`. Geocoding can return `REQUEST_DENIED` or `OVER_QUERY_LIMIT` inside HTTP 200. A permission denial alone tells you nothing about key validity. Check API access and quotas.
- Turn-by-turn steps come only with `steps`; a long route has hundreds.

## Functions

- `google-maps::places::search` — places matching words, optionally near a point, along a route or open now, a page at a time.
- `google-maps::places::nearby` — places of some kinds inside a circle, nearest or most popular first.
- `google-maps::places::autocomplete` — what the search box suggests for partial text.
- `google-maps::places::get` — one place: hours, rating, phone, website, price, local time; chargers or fuel prices with `energy`.
- `google-maps::places::reviews` — a place's rating and up to five reviews.
- `google-maps::places::photos` — addresses of a place's photos.
- `google-maps::addresses::geocode` — where an address or place name is.
- `google-maps::addresses::reverse` — the addresses at a point.
- `google-maps::routes::compute` — a route with distance, time and a Google Maps link; steps, transit lines, tolls, fares and the fuel-efficient route when asked.
- `google-maps::routes::matrix` — times and distances from each origin to each destination; at most 100 trips (origins times destinations) unless the person set another limit, and never more by transit.
- `google-maps::street-view::link` — a link that opens Street View at a point.
- `google-maps::weather::current` — the weather at a point now.
- `google-maps::air-quality::current` — the air quality at a point now.
- `google-maps::saved::list`, `google-maps::saved::add`, `google-maps::saved::remove` — saved places by list (planned).
- `google-maps::lists::create`, `google-maps::lists::share` — make or share a list (planned).
- `google-maps::labels::list`, `google-maps::labels::set` — Home, Work and labelled places (planned).
- `google-maps::contributions::list` — the person's own reviews, photos and edits (planned).
- `google-maps::reviews::write` — rate and review a place as the person (planned).
- `google-maps::photos::upload` — add a photo to a place (planned).
- `google-maps::places::suggest-edit` — suggest a change to a place or add a missing one (planned).
- `google-maps::history::list` — the person's search and directions history (planned).
- `google-maps::timeline::read` — where the person was, from their phone's Timeline export (planned).
- `google-maps::places::busy-times` — how busy a place usually is and is now (planned).
- `google-maps::transit::departures` — next departures at a stop (planned).
- `google-maps::location-sharing::list` — where people sharing their location are (planned).
- `google-maps::places::book` — book a table or appointment from a place's page (planned).
- `google-maps::maps::image` — a picture of the map around a point or route (planned).
- `google-maps::navigation::start` — turn-by-turn guidance (not possible: on the phone).
- `google-maps::offline-maps::download` — an offline map (not possible: on the phone).
- `google-maps::location::share` — share one's live location (not possible: on the phone).
- `google-maps::parking::save` — save where one parked (not possible: on the phone).
- `google-maps::live-view::open` — Live View or Immersive View (not possible: on the phone).
- `google-maps::incidents::report` — report a road incident (not possible: only while navigating in the app).

The language, region and units come from the worker's settings `language`, `region` and `units`; a call's own `language` or `region` wins. The setting `matrixTripsMost` limits a matrix, and no call can raise it.
