# withings

Withings sleep mats (Sleep Analyzer, Sleep Rx), scales, blood pressure monitors and watches as functions on the engine, for any Withings account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It is the Withings source of the [`health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/health) layer (`withings::health::pull` hands measurements, activity days, workouts and nights with their stages to it in the layer's shapes), and keeps what only Withings has reachable under its own name: every measure type, heart rate zones, a night minute by minute. It only reads; nothing writes to Withings. It holds no token and sends every request through `connect::request`.

## Install

```sh
iii call compose::add worker=withings worker=connect worker=health
```

`health` is only needed for the layer; Withings' own functions work with `connect` alone.

## Quickstart

With an account connected (below):

```sh
iii call withings::sleep::list from=2026-12-01 to=2026-12-10
# { "nights": [ { "id": 2081804182, "date": "2026-12-10", "device": "Sleep Analyzer", "data": { "total_sleep_time": 18660, "deepsleepduration": 5820, … } } ], "more": false }

iii call withings::measures::list types='[1,6]' start=2026-12-01T00:00:00Z
# { "groups": [ { "id": 101, "date": "…", "device": "Body+", "measures": [ { "type": 1, "name": "weight_kg", "value": 65.75 } ] } ], "more": false }

iii call health::sync providers='["withings"]'
# { "pulled": [ { "provider": "withings", "status": "done", "received": 412, … } ], … }
```

## Configuration

Entry `withings` in iii's configuration worker. Change it with `configuration::set`; the next pull uses the new value, without a restart. They shape only `withings::health::pull`.

| Setting | Default | What it does |
| --- | --- | --- |
| `requestsPerPull` | `20` | The most requests one pull sends to Withings |
| `nightsPerPull` | `7` | Nights whose stages one pull reads from Sleep Get (a request each, two for a night over 24 hours) |
| `recentDays` | `3` | Recent days every pull reads again whole and declares complete, so a deletion in Withings reaches the layer; `0` turns it off |
| `backfillFrom` | `""` | The first day the first pull reads, `YYYY-MM-DD`; empty for the account's whole history |

```json
{ "id": "withings", "value": { "requestsPerPull": 40 } }
```

Withings allows 120 requests a minute for the whole app, shared by every connected account.

### Connecting Withings

Withings has no app registration on the fly, so whoever runs the engine registers a partner app once:

1. At [developer.withings.com](https://developer.withings.com), create an application in the developer dashboard (the free Public API plan is enough to start).
2. Give it the callback URL that `connect::clients::list` shows for Withings, `<public_url>/connect/callback`.
3. Put the client secret in the secret store with `connect` as its reader, and give connect the app: `iii call connect::clients::set service=withings client_id=… client_secret=secret://WITHINGS_SECRET`.

Then a person opens `<public_url>/connect`, names the account and presses **Connect Withings**, and agrees on Withings' page to `user.info`, `user.metrics` and `user.activity`. An agent can hand over the same thing as a link with `connect::accounts::sign-in` `{"service":"withings"}`. Withings replaces the refresh token at every renewal (access tokens last 3 hours); connect keeps up by itself.

What the plan decides, as Withings states it:

- The free plan takes up to 100 connected users and 120 requests a minute.
- Accounts created after 12 October 2026 need Withings+ to share data with an app on the free plan.
- The Advanced Biomarkers fields of a night (sleep score, heart and breathing rate, snoring, breathing disturbances, apnea-hypopnea index, HRV) need a paid plan since 2026. Without it they are absent: the layer gets the night's stages and durations without a score, and `withings::sleep::list` leaves those fields out.

## Functions

Every function takes `account`, the name of a connected Withings account, and uses the default account without it. All of them only read, and are `readOnly`.

| Function | Does |
| --- | --- |
| `withings::health::pull` | Records changed since a cursor, in the health layer's shapes; `health` calls it, call `health::sync` instead |
| `withings::devices::list` | The devices on the account, with model, battery and when each last sent data |
| `withings::measures::list` | Measure groups between two moments, every type decoded: body composition, blood pressure, temperature, SpO2, pulse wave velocity, vascular age, ECG intervals, AFib |
| `withings::activity::list` | Days of activity per device: steps, distance, floors, active time, calories, heart rate zones |
| `withings::sleep::list` | Nights with every number Withings gives |
| `withings::sleep::series` | One night at full resolution (at most 24 hours): its states, and heart rate, breathing rate, snoring, RMSSD, SDNN and movement minute by minute |
| `withings::workouts::list` | Workouts with their category and every number Withings recorded |
| `withings::intraday::get` | Activity at full resolution over at most 24 hours |

### What the pull hands the layer

| Withings | Layer |
| --- | --- |
| Getmeas: weight, height, fat-free mass, fat ratio, fat mass, blood pressure, heart pulse, temperature (12 and 71), SpO2, skin temperature, muscle mass, hydration, bone mass, VO2max | One `sample` each, key `meas/<grpid>/<type>`, at the group's moment, in the account's zone. A group the device could not tell was this person's (`attrib` 1, someone else on the scale) is left out |
| Getactivity: one day per device | `daily` records: `steps`, `distance`, `floors` (elevation), `active_energy` (calories), `total_energy` (totalcalories), `active_minutes` ((moderate + intense) / 60) |
| Getworkouts | `workout`, key `workout/<id>`, its activity from the category (an unknown code is `other`), with the code in `details` |
| Sleep Getsummary and Sleep Get | `sleep`, key `sleep/<id>`, with `stages` from Sleep Get's states, `stage_seconds` from the durations, `score` from `sleep_score`, and every number in `details` |

Every record's `origin.device` is the device by name (`Sleep Analyzer`, `Body+`). Data Withings imported from another app (`brand` 18) is named for that app's tracker, such as `GoogleFit tracker`, so the layer keeps it apart from Withings' own devices and never adds the two up. Withings is metric, so no record names a unit of its own.

The cursor is a JSON string the layer keeps. For each of Getmeas, Getactivity, Getworkouts and Getsummary it holds a `lastupdate` watermark, or the page offset of a sweep under way; a finished sweep's new watermark is when it began, by Withings' clock where it says, ten minutes back. A pull reads a page of each in turn, starting where the last pull's budget ran out, within `requestsPerPull`, keeping room for stages. A page with more records than one answer may hold (the layer takes 5000) is handed in as far as it fits; the sweep stays on that page, same offset and watermark, with how many went in, and the next pull reads it again and hands in the rest. A changed night waits in the cursor (its id and date, never a value) until its stages are read, newest first, `nightsPerPull` a pull; it is never handed in without stages and then again with them, and however many wait (a long backfill), none is dropped. `more` is true while a sweep has history left or a night waits. Once every sweep has caught up, a pull reads the last `recentDays` days again by date and declares each type it read whole in `complete`, so what was deleted in Withings is deleted in the layer: Withings has no deletion feed, and `lastupdate` does not see deletions.

## What the API does not reach

Withings' public API does not give these; they need another route (a signed-in web session, built elsewhere), not this worker:

- The Health Improvement Score, Readiness and the other scores Withings' API lists as coming soon.
- The sub-scores behind the sleep score (duration, depth, regularity, interruptions).
- Programs, coaching and Withings+ content.

## Needs from Connect

Withings signs in in ways connect cannot describe yet. `src/service.ts` is the closest description that registers; each gap, and what it means today:

- **An extra parameter on token requests.** Withings' token endpoint wants `action=requesttoken` beside `grant_type`, `code` and the rest. Connect has `authorization_params` for the consent page but nothing for the token request, so the code exchange and every renewal fail until it does (a `token_params` field would do).
- **Who signed in, from the token answer.** Withings has no who-am-I for public apps; the person is the `userid` in the token answer. Connect's `identity` only reads a `GET` answer. The description names `GET /v2/user?action=getdevice` and the first device's `hash_deviceid` as the closest: it checks the token, but an account with no device cannot be connected, and a person who changes their first device looks like someone else. Needed: an identity read from the token answer (`identity: { from: "token", id: "userid" }`).
- **A failure that is a number other than 0.** Withings answers HTTP 200 with `status` 0 for success and any other number for failure. `api.failed` takes one value to compare with (`equals`), not "anything but 0", so the worker reads `status` itself and fails with `WithingsRefused`.
- **Refused-token statuses as numbers.** `api.token_refused` with `field: "status"` and `values: ["100", "101", "102", "200", "401"]` works today because connect compares a number as its text; the description relies on that.
- **No PKCE documented.** Connect always sends a PKCE challenge. Withings documents none; if it refuses one, connect needs a switch to leave PKCE out.
- **Possibly a form-encoded POST.** Withings' spec lists parameters as query parameters and its examples send `POST` forms. The worker sends `GET` with query parameters, since connect sends a body only as JSON. If Withings refuses `GET` for an action, connect needs a form body (`application/x-www-form-urlencoded`).

None of this was tried against Withings itself: the worker is tested on a stand-in for connect with answers written from Withings' documentation.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Withings account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Withings refused the sign-in, even after renewing it | A person opens its `sign_in_url` |
| `WithingsRefused` | Withings said no in its answer's `status`: 601 is its rate limit (try again in a minute), others a bad parameter or a timeout | Read its `status` and `reason` |
| `RangeRefused` | A span over 24 hours, or one that ends before it starts, for `withings::sleep::series` or `withings::intraday::get` | Ask for one day at a time |
| `ServiceUnavailable` | Withings or connect could not be reached | Try again later |
| `ServiceRefused` | Withings answered with an HTTP error | Read its `reason` |
| `UnexpectedAnswer` | Withings answered in a shape this worker does not read; the reason names the fields, never their values | Report it |

`withings::health::pull` answers every failure as `PullRefused` with a reason the `health` worker shows: a refused sign-in carries connect's `sign_in_url`; a rate limit says the next sync goes on from the last cursor.

## Permissions

Every function only reads, so agents may call them without approval. `withings::on-config-change` is the settings reload hook: the engine calls it, agents may not.

## Observability

Function payloads stay out of the engine's traces (`III_DISABLE_TRACE_PAYLOADS`). A pull's wide event carries `pull`: requests per endpoint, records per type, nights staged, waiting and refused, sweeps still behind, the types declared complete, and whether the cursor was new, kept or unreadable. Withings' own functions carry `read`: the endpoint and how many items came back. No event carries a value, a day measured, a device id, a user id or a time zone.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Withings is reached and signs people in |
| `src/contracts.ts` | The functions' contracts and failures |
| `src/answers.ts`, `src/api.ts` | Withings' answers, and one request with its `status` read |
| `src/catalog.ts`, `src/mapping.ts`, `src/time.ts` | Withings' codes in words, and its records in the layer's shapes |
| `src/cursor.ts`, `src/reads.ts`, `src/run.ts`, `src/phases.ts`, `src/pull.ts` | The health pull: its cursor, its pages, its working state, its phases in order, and its failures |
| `src/own.ts`, `src/series.ts`, `src/shared.ts` | Withings' own reads: by day, at full resolution, and what they share |
| `src/settings.ts` | What a person tunes |
| `tests/` | The functions against a stand-in for connect with Withings' documented answers |
