# google-health

Fitbit, Pixel Watch and everything else in Google's health platform as functions on the engine, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It is the Google Health source of the [`health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/health) layer (`google-health::health::pull` hands samples, daily values, nights with their stages, workouts and wear time to it in the layer's shapes), and keeps Google Health's own view reachable under its own name: any data type point by point with where it came from, the reconciled stream, daily roll-ups, paired devices. It only reads; nothing writes to Google Health. It holds no token and sends every request through `connect::request`.

## Install

```sh
iii call compose::add worker=google-health worker=connect worker=health
```

`health` is only needed for the layer; Google Health's own functions work with `connect` alone.

## Quickstart

With a Google account connected and Google Health turned on for it (below):

```sh
iii call google-health::data-points::list data_type=weight from=2026-12-01 to=2026-12-10
# { "points": [ { "day": "2026-12-09", "id": null, "origin": { "platform": "FITBIT", "device": "Fitbit Air", … },
#   "values": { "weightGrams": "72500", "sampleTime": { … } } } ], "next_page_token": null }

iii call google-health::daily::roll-up data_type=steps from=2026-12-01 to=2026-12-10
# { "days": [ { "date": "2026-12-01", "values": { "countSum": "8430" } }, … ], "next_page_token": null }

iii call health::sync providers='["google-health"]'
# { "pulled": [ { "provider": "google-health", "status": "done", "received": 3120, … } ], … }
```

## Configuration

Entry `google-health` in iii's configuration worker. Change it with `configuration::set`; the next call uses the new value, without a restart. They shape `google-health::health::pull`, and `requestsPerPull` also bounds `google-health::origins::list`.

| Setting | Default | What it does |
| --- | --- | --- |
| `requestsPerPull` | `30` | The most requests one pull, or one `google-health::origins::list`, sends to Google (1 to 250) |
| `pageSize` | `1000` | Data points asked for in one request (100 to 5000); sleep and exercise come 25 at a time whatever it says. A pull stops before a page that could take its answer past 5000 records |
| `rereadDays` | `3` | Recent days every pass reads again in full, a day at a time, and declares complete, so a change or deletion at Google reaches the layer (1 to 14) |
| `lateDays` | `7` | Recent days a pass reads again once a day, for data a tracker or app uploads late (1 to 30) |
| `rereadEveryMinutes` | `60` | While history is still being read, how often a pass reads the recent days again; once history is done, every pull does (0 to 1440) |
| `backfillFrom` | `""` | The earliest day, `YYYY-MM-DD`, the pull reaches back to; empty for as far back as Google Health has data |

```json
{ "id": "google-health", "value": { "requestsPerPull": 60 } }
```

Google allows 300 requests a minute per person, an unverified app fewer.

### Connecting

Google Health is one service of the Google suite in connect, so whoever runs the engine uses the suite's one Google OAuth app ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and, once, in its Google Cloud project:

1. Enables the **Google Health API**.
2. Adds the three scopes this worker asks for to the OAuth consent screen. All three are restricted scopes:
   - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
   - `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
   - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
3. Keeps the app's publishing status **In production**. In Testing, Google expires refresh tokens after 7 days, and every account would have to sign in again each week.

An app Google has not verified for restricted scopes can be used by at most 100 people and shows them a warning at consent ("Google hasn't verified this app"), which they pass through **Advanced**. That is enough for one household.

Then a person opens `<public_url>/connect`. A Google account already connected for Gmail, Drive or the rest turns Google Health on with one click, and agrees at Google to the three health scopes only; a new one ticks Google Health under **Google** and presses **Connect Google**. An agent can hand over the same thing as a link with `connect::accounts::sign-in` `{"service":"google-health"}`.

A Google account that has never set up Google Health (or the Fitbit app on it) has no health data: every function fails with `HealthNotSetUp` and the link where the person sets it up.

### Which route reaches Fitbit data

- **The Google Health API v4** (`health.googleapis.com`), which this worker uses. It is where Fitbit, Pixel Watch and the Google Health app's data lives now.
- **Not the Fitbit Web API.** It answers 410 Gone since 2 November 2026.
- **Not Google Fit's REST API.** Google is retiring it; it never had Fitbit's data.
- **Not Health Connect.** It is an Android store on the phone with no server API. Data that only lives there reaches the layer through a client on the phone that reads it and calls `health::ingest`; what Health Connect syncs into Google Health comes through this worker with platform `HEALTH_CONNECT`.

### The Apple Health question

The Google Health iOS app copies Apple Health data into Google Health, but only three months of history back from the moment it is connected, and then what comes after. Those points carry `platform: HEALTH_KIT`, and the layer keeps them as a source of their own (origin app `health_kit/<bundle id>`), apart from the Fitbit's, so nothing is counted twice.

To see what arrived and how far back it goes:

- At Google: `google-health::origins::list data_types='["steps","weight","sleep"]' from=2025-01-01` lists each platform, app and device with its point count and its `first` and `last` time; the `HEALTH_KIT` rows' `first` is where the copied history begins. When `complete` is false the request limit stopped it, and `stopped` says where.
- In the layer: `health::coverage provider=google-health` lists the sources with their first and last day per kind; the sources whose app starts with `health_kit/` are the copied Apple Health data.

Anything older than those three months needs an Apple Health export brought in some other way, such as the [`apple-health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/apple-health) worker.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. All of them only read, and are `readOnly`. Days (`from`, `to`) are the person's own days, by the clock where the data was recorded.

| Function | Does |
| --- | --- |
| `google-health::health::pull` | Records changed since a cursor, in the health layer's shapes; `health` calls it, call `health::sync` instead |
| `google-health::identity::get` | The account's Google Health user id and its old Fitbit user id |
| `google-health::devices::list` | The Fitbit trackers and scales paired with the account: model, type, battery, last sync (never their MAC address) |
| `google-health::data-points::list` | One data type's points between two days, newest first, each with its platform, app, device and recording method and Google's own fields; `source_family` narrows the sources; pages with `page_token` |
| `google-health::data-points::reconcile` | The same with overlapping sources merged into one stream, as the Google Health app shows it; no origin per point |
| `google-health::daily::roll-up` | A data type added up per day as Google counts it (steps' `countSum`); at most 90 days, 14 for heart-rate, active-minutes, total-calories and calories-in-heart-rate-zone |
| `google-health::origins::list` | Which platforms, apps and devices wrote points of up to ten types between two days, with counts and first and last time seen |

ECG and irregular-rhythm notifications are not offered: they sit behind scopes this worker does not ask for, and take no day range.

### What the pull hands the layer

| Google Health | Layer |
| --- | --- |
| `steps`, `distance`, `floors`, `active-energy-burned`, `basal-energy-burned`, `active-zone-minutes` | One `sample` per point, usually a minute: `steps`, `distance` (m), `floors`, `active_energy`, `basal_energy` (kcal), `active_minutes` (as Fitbit counts them: a cardio or peak minute counts two). A worn minute without a step has no count at Google and is 0 steps here |
| `steps`, a wearable's one-minute points | `daily` `wear_time` per day and device: the minutes it has a point for, with a count or without. See below |
| `heart-rate`, `heart-rate-variability`, `oxygen-saturation`, `vo2-max`, `weight`, `body-fat`, `height` | One `sample` each: `heart_rate`, `hrv_rmssd` and `hrv_sdnn`, `spo2`, `vo2_max`, `weight` (kg), `body_fat`, `height` (m) |
| `daily-resting-heart-rate`, `daily-heart-rate-variability`, `daily-oxygen-saturation`, `daily-respiratory-rate`, `daily-sleep-temperature-derivations`, `daily-vo2-max` | `daily` records: `resting_heart_rate`, `hrv_rmssd`, `spo2`, `respiratory_rate`, `skin_temperature_deviation` (the night's wrist temperature against the person's baseline), `vo2_max` |
| `total-calories`, rolled up by day | `daily` `total_energy` |
| `sleep` | `sleep`, key `sleep/<id>`, on the day it ended, with its stages (Fitbit's RESTLESS minutes count as awake), seconds per stage, and Google's own numbers in `details` |
| `exercise` | `workout`, key `exercise/<id>`, with activity, distance, energy, steps and heart rate |

Every record's origin is the platform with the app that wrote it and the device by name (`fitbit` with `Fitbit Air`, `health_kit/com.apple.Health` with `iPhone`), so each source stays its own. A point whose value or time cannot be read is left out and counted, never guessed. Samples without an id of their own at Google are keyed by type, time and origin, never by the user id Google puts in a point's name.

**Wear time.** A Fitbit or Pixel Watch writes a steps point for every minute it is worn, without a `count` when no step was taken, and none for a minute off the wrist. So the minutes with a point are the minutes the device was worn, and a day with `steps` 0 and wear time is a still day, not a missing one. Only one-minute points from platform `FITBIT` that were not entered by hand count: a phone writes no point for a still minute and is not worn. Wear time comes only for the days a pass read whole in one answer (the recent days, below), and those days are declared complete for it, so a day whose points went away loses its wear time too. History read by the backfill gets none: its days come a page at a time and could be counted short.

**The cursor.** Google Health has no change feed, so two things go on side by side, one request at a time within `requestsPerPull`. A pass reads days again one day at a time, newest first, every type in turn and then the day's total calories, and declares each type's day it read whole in one answer in `complete`, so what Google deleted is deleted in the layer. It reads from tomorrow (UTC) back to the last `rereadDays` days, or back to the last day the previous pass read when that is earlier: after a pause, such as weeks waiting for a sign-in, every day in between is read, a day at a time across pulls. Once a day it reaches back `lateDays` instead, for data uploaded late. A day of a type that does not fit in what is left of an answer is read again from its start in the next one; a type's day with more than 5000 points never fits, so it is read a page at a time and not declared (its deletions do not reach the layer). The backfill walks each type back through history from the first pass's first day, newest first, with no lower bound but `backfillFrom`, so months without data cost one request; total calories are rolled up 14 days a request down to the oldest day any type had a point. Every list and roll-up follows Google's page token to the end, even past an empty page. `more` is true while a pass is under way or history is left. A pull that Google rate-limits after some progress keeps what it read and goes on from there next time; a refused page token reads that stretch again from its start.

**What a pass still misses.** Data that reaches Google Health more than `lateDays` days after the day it belongs to, once that day's passes are done, is never read, nor is a deletion of it: raise `lateDays` for a tracker that syncs rarely. A pass costs at least a request per type and day (22 a day: 21 types and the total calories), so a long pause takes many pulls to catch up. A type's day is declared whole only when all its pages fit in one answer: a day of more than 5000 points, or one needing more pages than `requestsPerPull` (only with a small `pageSize`), is read but never declared, so deletions on it do not reach the layer.

## What the API does not reach

- Types outside the three scopes, such as nutrition and hydration logs, cycle tracking, moods, symptoms, blood glucose, ECG and irregular-rhythm notifications: Google answers 403 for them. Adding one is a scope on the consent screen and in `src/service.ts`, and every account agreeing again.
- What the Google Health API v4 has no data type for (its discovery document, revision 20261209): the Daily Readiness score, the sleep score, the stress management score, and Premium programs and coaching.
- Anything that never left the phone: Health Connect data not synced to Google Health, and Apple Health history before the three months the iOS app copies.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Google refused the sign-in even after renewing it, or Google Health is not turned on for the account | A person opens its `sign_in_url` |
| `HealthNotSetUp` | The Google account has never set up Google Health (Google's `ACCOUNT_NOT_LINKED`) | The person opens `set_up_url` in a browser signed in to that account |
| `RateLimited` | Google Health answered 429: 300 requests a minute per person, fewer for an unverified app | Wait `retry_after_seconds` when given, else a minute |
| `ServiceUnavailable` | Google or connect could not be reached | Try again later |
| `ServiceRefused` | Google answered with another error: 403 for a type outside the scopes, 400 for a bad range or page token | Read its `status` and `reason` |
| `UnexpectedAnswer` | Google answered in a shape this worker does not read; the reason names the fields, never their values | Report it |

`google-health::health::pull` answers every failure as `PullRefused` with a reason the `health` worker shows; a refused sign-in carries connect's `sign_in_url`, and `HealthNotSetUp` its `set_up_url` in the same place.

## Permissions

Every function only reads, so agents may call them without approval. `google-health::on-config-change` is the settings reload hook: the engine calls it, agents may not.

## Observability

Function payloads stay out of the engine's traces (`III_DISABLE_TRACE_PAYLOADS`). A pull's wide event carries `pull`: requests, records per data type, points skipped, windows declared, types still backfilling, whether it was rate-limited, and whether the cursor was new, read or unreadable. Google Health's own functions carry the data type and counts. Every request carries the account's name and the status Google answered. No event carries a value, a day measured, a device's name or a user id.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Google Health is reached and which scopes it asks for |
| `src/contracts.ts`, `src/failures.ts` | The functions' contracts, and the failures beyond connect's |
| `src/google.ts` | One request through connect, with Google's errors read; listing points and daily roll-ups |
| `src/types.ts`, `src/points.ts` | Google Health's data types and their day filters; reading one point |
| `src/records.ts`, `src/sessions.ts`, `src/wear.ts` | Points in the layer's shapes: samples and days, nights and workouts, wear time |
| `src/cursor.ts`, `src/steps.ts`, `src/pull.ts` | The health pull: its cursor, its one-request steps, and the loop with its failures |
| `src/pass.ts`, `src/backfill.ts`, `src/batch.ts` | The pass over recent days a day at a time, the backfill through history, and what one answer holds |
| `src/reads.ts` | Google Health's own reads |
| `src/settings.ts` | What a person tunes |
| `tests/` | The functions against a stand-in for connect with a fake Google Health |
| `live/` | A fake Google Health for proving the worker on a local engine with `packages/google-suite/live/stand-in.ts` |
