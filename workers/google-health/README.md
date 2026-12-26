# google-health

Fitbit, Pixel Watch and everything else in Google's health platform as functions on the engine, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It is the Google Health source of the [`health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/health) layer: `google-health::health::pull` hands samples, daily values, nights with their stages, workouts and wear time to it in the layer's shapes, one account at a time. It keeps Google Health's own view reachable under its own name (any data type point by point with where it came from, the reconciled stream, daily roll-ups, paired devices), and serves the rest of the API's reads behind services a person turns on one by one (ECG and irregular-rhythm notifications, a workout's route, food and water, cycle tracking, moods, symptoms and mindfulness, the profile). What the API does not offer, and the writes this worker has not run against a real account (the ten logs, deleting or editing a point, changing settings), are answered with the health layer's `NotOffered` and the route that reaches them, the Google Health app for all but being told of changes. It holds no token and sends every request through `connect::request`.

## Install

```sh
iii call compose::add worker=google-health worker=connect worker=health
```

`health` is only needed for the layer; Google Health's own functions work with `connect` alone. `google-health::exercises::route` puts a workout's route into iii's stock [`storage`](https://github.com/iii-hq/workers/tree/main/storage) worker, in the bucket the worker's environment names: `GOOGLE_HEALTH_ROUTE_BUCKET`, `google-health` unless set. The bucket must exist there. A route stays in it until someone deletes it, and whoever can read the bucket can read every route in it.

**What is not established.** Nothing here has run against Google's live service: every test and every proof on an engine answered from the fakes in `tests/` and `live/`. What the worker sends rests on Google's discovery documents of v4 and v4beta, revision 20261210, checked in under `discovery/` as fetched from `https://health.googleapis.com/$discovery/rest?version=v4` and `?version=v4beta`; `tests/discovery.test.ts` holds that every path, query parameter, scope, data type and field of a body the worker sends is in them, and that the fakes answer in their shapes. The documents do not settle which scope Google wants for each data type, how Google takes the units a log sends (`weightGrams`, `heightMillimeters`, `distanceMillimeters`, kcal, millilitres), how it applies the day filters, or that the TCX export answers JSON holding the document: each function they touch says so in its description. Nothing here writes to Google Health. The ten logs, deleting and editing a point and changing settings refuse with `NotOffered`: this worker has not run them against a real account. A log has one more reason: a wrong point it wrote could not be deleted here, and the pull reads points entered by hand back into the health layer, where a wrong one would stay as a source record. Each log still builds the request it would send, and `tests/discovery.test.ts` holds that request to the documents, scalar types and formats included; how Google takes its units and shapes is not established. Changing settings goes through two `PATCH` methods, one for the settings and one for the profile, so one call changing both could land the first and fail the second.

## Quickstart

With a Google account connected and Google Health turned on for it (below):

```sh
iii call google-health::data-points::list data_type=weight from=2026-12-01 to=2026-12-10
# { "points": [ { "day": "2026-12-09", "id": "made-up-weigh-in-1", "origin": { "platform": "FITBIT", "device": "Fitbit Air", … },
#   "values": { "weightGrams": "72500", "sampleTime": { … } } } ], "next_page_token": null }

iii call google-health::daily::roll-up data_type=steps from=2026-12-01 to=2026-12-10
# { "days": [ { "date": "2026-12-01", "values": { "countSum": "8430" } }, … ], "next_page_token": null }

iii call health::sync providers='["google-health"]'
# { "pulled": [ { "provider": "google-health", "account": "personal", "status": "done", "received": 3120, … } ], … }
```

## Configuration

Entry `default-google-health` in the default Compose namespace (`google-health` when started directly). Change it with `configuration::set`; the next call uses the new value, without a restart. They shape `google-health::health::pull`, and `requestsPerPull` also bounds `google-health::origins::list`. Where routes go is the machine's, not a setting: `GOOGLE_HEALTH_ROUTE_BUCKET` in the worker's environment (Install).

| Setting | Default | What it does |
| --- | --- | --- |
| `requestsPerPull` | `30` | The most requests one pull, or one `google-health::origins::list`, sends to Google (1 to 250) |
| `pageSize` | `1000` | Data points asked for in one request (100 to 5000); sleep and exercise come 25 at a time whatever it says, heart-rate variability half as many. A pull stops before a page that could take its answer past 5000 records |
| `rereadDays` | `3` | Recent days every pass reads again in full, a day at a time, and declares complete, so a change or deletion at Google reaches the layer (1 to 14) |
| `lateDays` | `7` | Recent days a pass reads again once a day, for data a tracker or app uploads late (1 to 30) |
| `rereadEveryMinutes` | `60` | While history is still being read, how often a pass reads the recent days again; once history is done, every pull does (0 to 1440) |
| `backfillFrom` | `""` | The earliest day, `YYYY-MM-DD`, the pull reaches back to; empty for as far back as Google Health has data. The days of `rereadDays` and `lateDays` are read whatever it says. A type whose history is done is not read further back when this changes: `health::sources::forget provider=google-health` deletes what was handed in and the next sync starts over |

```json
{ "id": "default-google-health", "value": { "requestsPerPull": 60 } }
```

Google allows 300 requests a minute per person by default, and 2.5 a second (150 a minute) per person for an app it has not verified ([Google Health API, "Quotas and Rate Limits"](https://developers.google.com/health/rate-limits)). Each account has its own allowance, and a pull reads one account.

### Connecting

Google Health is several services in connect, with a grant of their own that Google gives in the same press as the rest of Google. `google-health` reads the everyday data and each additional service is opt-in. In the list a person connects from, each of them is ticked, to untick what the account does not need. Connect turns a service on only when all its `.readonly` scopes were granted (and nutrition's one scope), so an account is read without ever granting an ECG or a cycle. Scopes below are under `https://www.googleapis.com/auth/googlehealth.`:

| Service (shown as) | Scopes | Functions |
| --- | --- | --- |
| `google-health` (Google Health) | `activity_and_fitness`, `health_metrics_and_measurements`, `sleep` and `settings`, each `.readonly` and `.writeonly` (`pairedDevices.list` takes only `settings.readonly`) | The pull, identity, devices, data points, roll-ups, origins, `settings::get` |
| `google-health-heart-rhythm` (… (ECG and irregular rhythm)) | `ecg.readonly`, `irn.readonly` | `ecg::list`, `rhythm-notifications::list`, `rhythm-notifications::status` |
| `google-health-location` (… (workout routes)) | `activity_and_fitness.readonly`, `location.readonly`: the TCX export takes both in one token | `exercises::route` |
| `google-health-nutrition` (… (food and water)) | `nutrition.writeonly` (Google has no scope that reads nutrition; this one reads only what this OAuth app logged, and this worker logs nothing) | `data-points::list` and `daily::roll-up` of `nutrition-log` and `hydration-log` |
| `google-health-cycle` (… (cycle)) | `reproductive_health.readonly`, `reproductive_health.writeonly` | `data-points::list` of `menstrual-period` and `ovulation-test` |
| `google-health-mind` (… (mind and symptoms)) | `mindfulness` and `logged_symptoms`, each `.readonly` and `.writeonly` | `data-points::list` of `moods`, `symptoms` and `mindfulness-session` |
| `google-health-profile` (… (profile)) | `profile.readonly`, `profile.writeonly` | `profile::get` |

The `.writeonly` scopes are asked for with the reads, so nobody signs in again once logging works; leaving one unticked on Google's page changes nothing else. Today the ten logs and `google-health::settings::set` refuse, and this worker writes nothing.

**Google Health has a grant of its own** because it has been reported to answer 403 `DISALLOWED_OAUTH_SCOPES` to a token that also carries another Google API's scopes. One press on **Connections** gets both.

Google keeps one token for that grant with every scope in it, so a request through one service carries the scopes of the others turned on too; the service a request names is what connect checks is on. A function whose service is not on fails with connect's `SignInRequired` and the link that turns it on.

Whoever runs the engine uses the suite's one Google OAuth app ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and, once, in its Google Cloud project:

1. Enables the **Google Health API**.
2. Adds to the OAuth consent screen the scopes of `google-health`, and those of each opt-in service anyone will turn on, as the table lists them.
3. Keeps the app's publishing status **In production**. Google says an app in Testing "is issued a refresh token expiring in 7 days" ([Google Identity, "Refresh token expiration"](https://developers.google.com/identity/protocols/oauth2#expiration)), so every account would have to sign in again each week.

Most Google Health scopes are restricted ([Google Health API, "App verification"](https://developers.google.com/health/app-verification)). Google says an app it has not verified shows a warning at consent, which a person passes through **Advanced**, and "will be limited to 100 new users until it is verified" ([Google Cloud Help, "Unverified apps"](https://support.google.com/cloud/answer/7454865)). How that cap counts the people of one suite app that also serves Gmail, Drive and the rest is not established here; whoever runs the engine reads Google's page and decides whether to have the app verified.

Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has Google Health and its additional services ticked: untick what the account should not hand over. Google asks for them on a page of their own. **Choose services** in the account's menu adds one later.

A Google account that has never set up Google Health (or the Fitbit app on it) has no health data: every function fails with `HealthNotSetUp` and the link where the person sets it up.

### Which route reaches Fitbit data

- **The Google Health API v4** (`health.googleapis.com`), which this worker uses. It is where Fitbit, Pixel Watch and the Google Health app's data lives now.
- **Not the Fitbit Web API.** Google announced its turndown for 30 September 2026 ([Google Health API newsletter](https://developers.google.com/health/newsletters)).
- **Not Google Fit's REST API.** This worker does not use it: Fitbit's and the Pixel Watch's data is in the Google Health API.
- **Not Health Connect.** It is a store on the Android phone that apps on the phone read ([Android Developers, "Health Connect"](https://developer.android.com/health-and-fitness/guides/health-connect)); this worker reaches no phone. Data that only lives there reaches the layer through a client on the phone that reads it and calls `health::ingest`; what Health Connect syncs into Google Health comes through this worker with platform `HEALTH_CONNECT`.

### The Apple Health question

The Google Health iOS app copies Apple Health data into Google Health: some history from before the moment it is connected, and then what comes after. How far back the first copy reaches is not established here; `google-health::origins::list` shows where it begins for an account. Those points carry `platform: HEALTH_KIT`, and the layer keeps them as a source of their own (origin app `health_kit/<bundle id>`), apart from the Fitbit's, so nothing is counted twice.

To see what arrived and how far back it goes:

- At Google: `google-health::origins::list data_types='["steps","weight","sleep"]' from=2025-01-01` lists each platform, app and device with its point count and its `first` and `last` time; the `HEALTH_KIT` rows' `first` is where the copied history begins. When `complete` is false the request limit stopped it, and `stopped` says where.
- In the layer: `health::coverage provider=google-health` lists the sources with their first and last day per kind; the sources whose app starts with `health_kit/` are the copied Apple Health data.

Anything older than what the app copied needs an Apple Health export brought in some other way, such as the [`apple-health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/apple-health) worker.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing.

Every function but the pull takes `account`, the name of a connected Google account, and uses the default account without it. Days (`from`, `to`) are the person's own days, by the clock where the data was recorded; times written (`at`, `start`, `end`) carry the offset where it happened, which Google keeps.

| Function | Does |
| --- | --- |
| `google-health::health::pull` | Records changed since a cursor, in the health layer's shapes, one account at a time; internal: `health` calls it, call `health::sync` instead |
| `google-health::identity::get` | The account's Google Health user id and its old Fitbit user id |
| `google-health::devices::list` | The Fitbit trackers and scales paired with the account: model, type, battery, last sync (never their MAC address) |
| `google-health::data-points::list` | One data type's points between two days, newest first, each with its id, its platform, app, device and recording method and Google's own fields; `source_family` narrows the sources; pages with `page_token` |
| `google-health::data-points::reconcile` | The same with overlapping sources merged into one stream, as the Google Health app shows it; no origin per point. Not for `heart-rate-notification`, `menstrual-period`, `moods`, `ovulation-test` or `symptoms`, which Google does not merge |
| `google-health::daily::roll-up` | A data type added up per day as Google counts it (steps' `countSum`), every type Google rolls up by day, v4beta's running form and mindfulness included; at most 90 days, 14 for heart-rate, active-minutes, total-calories and calories-in-heart-rate-zone |
| `google-health::origins::list` | Which platforms, apps and devices wrote points of up to ten types between two days, with counts and first and last time seen |
| `google-health::measurements::log` | Refuses with `NotOffered`: a weigh-in (kg, with a note), a body-fat reading (%) or a height (m) is logged in the Google Health app |
| `google-health::exercises::log` | Refuses with `NotOffered`: a workout (Google's exercise type, start and end, the totals known) is logged in the Google Health app |
| `google-health::sleep::log` | Refuses with `NotOffered`: a night (start and end, its stages when known) is logged in the Google Health app |
| `google-health::settings::get` | The account's units, time zone, language and how stride length is set |
| `google-health::ecg::list` | ECG readings, newest first, with Google's classification, average heart rate and waveform; `since` an instant. Through `google-health-heart-rhythm` |
| `google-health::rhythm-notifications::list` | Irregular-rhythm notifications, newest first. Through `google-health-heart-rhythm` |
| `google-health::rhythm-notifications::status` | Whether irregular-rhythm notifications are set up and checking, and when data last arrived. Through `google-health-heart-rhythm` |
| `google-health::exercises::route` | A workout's GPS route as Google's TCX export, written into iii's storage worker: answers `bucket`, `key` (`routes/<random uuid>.tcx`, naming neither the account nor the workout) and the count of trackpoints, never a position. A route over 10 MiB fails with `RouteTooLarge`. A write, left to approval. Through `google-health-location` |
| `google-health::profile::get` | Age, member since, and stride lengths set and worked out. Through `google-health-profile` |
| `google-health::food::log` | Refuses with `NotOffered`: something eaten (name, meal, energy, carbohydrate, fat, other nutrients) is logged in the Google Health app |
| `google-health::water::log` | Refuses with `NotOffered`: something drunk is logged in the Google Health app |
| `google-health::periods::log` | Refuses with `NotOffered`: a period is logged in the Google Health app |
| `google-health::ovulation-tests::log` | Refuses with `NotOffered`: an ovulation test's result is logged in the Google Health app |
| `google-health::moods::log` | Refuses with `NotOffered`: moods are logged in the Google Health app |
| `google-health::symptoms::log` | Refuses with `NotOffered`: symptoms are logged in the Google Health app |
| `google-health::mindfulness::log` | Refuses with `NotOffered`: a mindfulness session is logged in the Google Health app |

`google-health::data-points::list` and `::reconcile` read every type through the service whose scope reaches it: `menstrual-period` and `ovulation-test` through `google-health-cycle`; `moods`, `symptoms` and `mindfulness-session` (v4beta) through `google-health-mind`; `nutrition-log` and `hydration-log` through `google-health-nutrition`, which answers only what this OAuth app logged. The ten logs refuse with `NotOffered` and send nothing: this worker has not run one against a real account, and a point it wrote could not be deleted here. Each takes what the person would log and builds the request it would send, which `tests/discovery.test.ts` holds to the discovery documents. The v4beta types (`heart-rate-notification`, `mindfulness-session`, `running-vertical-oscillation`, `skin-temperature-sensors`, `speed`, `step-cadence`, `stride-length`) are read under `/v4beta/`, which Google may change. The functions that refuse are in the table below.

## What a person sees or does in the Google Health app, and how it is reached here

| In the Google Health (formerly Fitbit) app | Through the API | Needs another route | Not possible |
| --- | --- | --- | --- |
| See a day's steps, distance, floors, calories and active zone minutes | `google-health::daily::roll-up`, `google-health::data-points::list`; in the layer through `google-health::health::pull` |  |  |
| See heart rate through the day and resting heart rate | `google-health::data-points::list` (`heart-rate`, `daily-resting-heart-rate`) |  |  |
| See Health Metrics: HRV, SpO₂, breathing rate, skin temperature variation | `google-health::data-points::list` (`daily-heart-rate-variability`, `daily-oxygen-saturation`, `daily-respiratory-rate`, `daily-sleep-temperature-derivations`) |  |  |
| See skin temperature readings sensor by sensor | `google-health::data-points::list` (`skin-temperature-sensors`, v4beta) |  |  |
| See high and low heart-rate notifications | `google-health::data-points::list` (`heart-rate-notification`, v4beta) |  |  |
| See a night's sleep with its stages | `google-health::data-points::list` (`sleep`) |  |  |
| See cardio fitness (VO₂ max) | `google-health::data-points::list` (`vo2-max`, `daily-vo2-max`, `run-vo2-max`) |  |  |
| See workouts with their totals | `google-health::data-points::list` (`exercise`) |  |  |
| See running form: speed, step cadence, stride length, vertical oscillation | `google-health::data-points::list` and `google-health::daily::roll-up` (`speed`, `step-cadence`, `stride-length`, `running-vertical-oscillation`, v4beta) |  |  |
| See weight, body fat, height | `google-health::data-points::list` |  |  |
| See blood glucose and core body temperature readings | `google-health::data-points::list` (`blood-glucose`, `core-body-temperature`) |  |  |
| See one number where devices overlap, as the app merges them | `google-health::data-points::reconcile` |  |  |
| See paired devices and their battery | `google-health::devices::list` |  |  |
| See which apps and devices data came from (Apple Health, Health Connect) | `google-health::origins::list` |  |  |
| See who the account is | `google-health::identity::get` |  |  |
| Log a weigh-in, body fat or height |  | The app. `google-health::measurements::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| Log a workout by hand |  | The app. `google-health::exercises::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| Log a night of sleep by hand |  | The app. `google-health::sleep::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| See ECG readings and irregular-rhythm notifications | `google-health::ecg::list`, `google-health::rhythm-notifications::list`, `google-health::rhythm-notifications::status` (opt-in `google-health-heart-rhythm`) |  |  |
| See a workout's map | `google-health::exercises::route`: the workout's TCX export, put into iii's storage (opt-in `google-health-location`) |  |  |
| Log food |  | The app. `google-health::food::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| Log water |  | The app. `google-health::water::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| See periods and ovulation tests | `google-health::data-points::list` (`menstrual-period`, `ovulation-test`; opt-in `google-health-cycle`) |  |  |
| Log a period |  | The app. `google-health::periods::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| Log an ovulation test |  | The app. `google-health::ovulation-tests::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| See moods and symptoms | `google-health::data-points::list` (`moods`, `symptoms`; opt-in `google-health-mind`) |  |  |
| Log a mood |  | The app. `google-health::moods::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| Log a symptom |  | The app. `google-health::symptoms::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| See mindfulness sessions | `google-health::data-points::list` (`mindfulness-session`, v4beta; opt-in `google-health-mind`) |  |  |
| Log a mindfulness session |  | The app. `google-health::mindfulness::log` refuses: the API's `create` takes it, but this worker has not run a log against a real account, and could not delete one it wrote |  |
| See units, time zone and language | `google-health::settings::get` |  |  |
| See age, member since and stride lengths | `google-health::profile::get` (opt-in `google-health-profile`) |  |  |
| Delete a weigh-in, a workout, a night, a food or drink, a period, a test, a mood, symptoms or a session |  | The app. `google-health::data-points::delete` refuses: the API's `batchDelete` reaches them, but this worker has not run a delete against a real account; a delete cannot be undone, and whether a write-only scope reaches only what this app wrote is not established |  |
| Edit a logged weigh-in, workout or night |  | The app. `google-health::data-points::edit` refuses: the API's `dataPoints.patch` reaches them, but this worker has not run it against a real account, and it replaces the whole point, so a field left out is erased |  |
| See what was eaten and drunk |  | `google-health::food::list`: Google has no scope that reads nutrition, only `nutrition.writeonly`, which reads what this app logged (`google-health::data-points::list` of `nutrition-log` or `hydration-log`); the app shows the rest |  |
| Change units or stride length |  | The app's settings. `google-health::settings::set` refuses: the API updates settings and the profile, but this worker has not run it against a real account |  |
| Change time zone, language or automatic stride |  | `google-health::time-zone::set`: the API says updates to them are not supported |  |
| See the Daily Readiness score |  | `google-health::readiness::get`: no data type for it; its inputs (HRV, resting heart rate, sleep) are read above |  |
| See the sleep score |  | `google-health::sleep-score::get`: no data type for it; `health::sleep::stats` derives debt and regularity from the nights |  |
| See the sleep profile (sleeper type, the month's patterns) |  | `google-health::sleep-profile::get`: no data type for it |  |
| See snore and noise detection |  | `google-health::snore::get`: no data type for it |  |
| See the stress management score, Body Response, EDA scans |  | `google-health::stress-score::get`: no data type for them |  |
| See cardio load and target load |  | `google-health::cardio-load::get`: no data type for them; `time-in-heart-rate-zone` roll-ups hold the minutes they are built from |  |
| Set daily goals (steps, sleep, active zone minutes, weight) |  | `google-health::goals::set`: neither settings nor profile hold goals |  |
| Premium programs, guided workouts, the coach, badges |  | `google-health::coaching::get`: nothing of them in the API |  |
| See friends and the leaderboard |  | `google-health::friends::list`: the API reads one person's own data, not their friends' |  |
| Cheer, message or invite a friend |  | `google-health::friends::send`: the API sends nothing to other people |  |
| Post in the community |  | `google-health::community::post`: the API sends nothing to other people |  |
| Join or start a challenge or adventure |  | `google-health::challenges::list`: nothing of them in the API |  |
| Share data with family or others |  | `google-health::sharing::set`: no method shares data |  |
| Export all data |  | `google-health::export::start`: the API reads by type and day; `google-health::data-points::list` reads each type |  |
| Delete all data or the account |  | `google-health::account::delete`: no method for it |  |
| Set a device's alarms, clock face, notifications or firmware |  | `google-health::devices::set`: the API lists devices and changes none |  |
| Be told the moment data changes |  | `google-health::changes::watch`: the API notifies a subscriber (`projects.subscribers`) only at a public HTTPS endpoint the Google Cloud project verifies, which the engine does not have, and this worker does not use it; changes reach other workers through `health::changes::list` and `health::on-changed` after each `health::sync` |  |

Through the API: 22, 6 behind an opt-in service, 4 on v4beta. Needs another route: 32, each the Google Health app but being told of changes, which reaches other workers through the health layer; 13 of them (the ten logs, deleting and editing a point, changing settings) the API offers and this worker has not run against a real account, so they refuse. Not possible: 0.

Every method of the v4 and v4beta discovery documents in `discovery/` (revision 20261210) that reads or writes a person's data is called, but these: `dataPoints.get` of one point and `pairedDevices.get` of one device, which `data-points::list` and `devices::list` already give; `dataPoints.rollUp` over physical-time windows, whose answers `daily::roll-up` gives by the person's day; and `dataPoints.create`, `dataPoints.patch`, `dataPoints.batchDelete`, `updateSettings` and `updateProfile`, which this worker has not run against a real account, so the functions on them refuse. The logs build their requests to `create`, and `tests/discovery.test.ts` holds those to the document. The subscriber and subscription methods (`projects.subscribers`, data-change notifications to a verified public HTTPS endpoint) and the SMART Health Links methods are a project's, not a person's, and this worker calls none of them. Every data type of both documents is offered by `data-points::list`, and every one Google rolls up by day by `daily::roll-up`, each under the version that has it; `tests/discovery.test.ts` holds that. Every refusal answers `NotOffered`, with its reason and the route, since a route reaches each one (the app, or the health layer for changes); none is `NotPossible`, which is for what no route reaches. A refusal is declared as what it would be if it acted: a read is `readOnly`; a write to the person's own record (the logs, deleting, editing, settings, goals, a device, the time zone, an export, deleting the account, watching changes) is `onBehalf: "nobody_else"`; a send in their name (`friends::send`, `community::post`, `sharing::set`) is `onBehalf: "sends"` with `refuses`, its describe line and person-approval's `refusing`, so it refuses before it asks anyone.

Beyond the app: data that never left the phone (Health Connect data not synced to Google Health, and Apple Health history older than what the iOS app copies) reaches the layer through a client on the phone calling `health::ingest`, or the [`apple-health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/apple-health) worker.

### What the pull hands the layer

| Google Health | Layer |
| --- | --- |
| `steps`, `distance`, `floors`, `active-energy-burned`, `basal-energy-burned`, `active-zone-minutes` | One `sample` per point, usually a minute: `steps`, `distance` (m), `floors`, `active_energy`, `basal_energy` (kcal), `active_minutes` (as Fitbit counts them: a cardio or peak minute counts two). A worn minute without a step has no count at Google and is 0 steps here |
| `steps`, a wearable's one-minute points | `daily` `wear_time` per day and device: the minutes it has a point for, with a count or without. See below |
| `heart-rate`, `heart-rate-variability`, `oxygen-saturation`, `vo2-max`, `weight`, `body-fat`, `height` | One `sample` each: `heart_rate`, `hrv_rmssd` and `hrv_sdnn`, `spo2`, `vo2_max`, `weight` (kg), `body_fat`, `height` (m) |
| `blood-glucose`, `core-body-temperature`, `skin-temperature-sensors` (v4beta) | One `sample` each: `blood_glucose` (mmol/L, from Google's mg/dL divided by 18.0156), `body_temperature` (°C), `skin_temperature` (°C, the average of the point's sensors) |
| `daily-resting-heart-rate`, `daily-heart-rate-variability`, `daily-oxygen-saturation`, `daily-respiratory-rate`, `daily-sleep-temperature-derivations`, `daily-vo2-max` | `daily` records: `resting_heart_rate`, `hrv_rmssd`, `spo2`, `respiratory_rate`, `skin_temperature_deviation` (the night's wrist temperature against the person's baseline), `vo2_max` |
| `total-calories`, rolled up by day | `daily` `total_energy` |
| `sleep` | `sleep`, key `sleep/<id>`, on the day it ended, with its stages (Fitbit's RESTLESS minutes count as awake), seconds per stage, and Google's own numbers in `details` |
| `exercise` | `workout`, key `exercise/<id>`, with activity, distance, energy, steps and heart rate |

The types behind an opt-in service (`menstrual-period`, `ovulation-test`, `moods`, `symptoms`, `mindfulness-session`, `nutrition-log`, `hydration-log`) are not handed to the layer: a pull reads every account through the everyday service, and would fail for each account that has not turned the opt-in service on. Neither are the types the layer has no kind for (`electrocardiogram`, `irregular-rhythm-notification`, `heart-rate-notification`, the running form's `speed`, `step-cadence`, `stride-length`, `running-vertical-oscillation`, and the zone and daily roll-ups the layer does not take); `google-health::data-points::list` reads every one of them.

Every record's origin is the platform with the app that wrote it and the device by name (`fitbit` with `Fitbit Air`, `health_kit/com.apple.Health` with `iPhone`), so each source stays its own. A point whose value or time cannot be read is left out and counted, never guessed. Samples without an id of their own at Google are keyed by type, time and origin, never by the user id Google puts in a point's name.

**Wear time.** A Fitbit or Pixel Watch writes a steps point for every minute it is worn, without a `count` when no step was taken, and none for a minute off the wrist. So the minutes with a point are the minutes the device was worn, and a day with `steps` 0 and wear time is a still day, not a missing one. Only one-minute points from platform `FITBIT` that were not entered by hand count: a phone writes no point for a still minute and is not worn. Wear time comes only for the days a pass read whole in one answer (the recent days, below), and those days are declared complete for it, so a day whose points went away loses its wear time too. History read by the backfill gets none: its days come a page at a time and could be counted short.

**Several accounts.** Every Google account connected with Google Health on is a source of its own. A pull answers for one account at a time, in name order, and names it in `account`; the cursor keeps each account's place apart. An account stays the one being read while it has more (history, or a pass under way), then the next one is; after the last one `more` is false, and the next sync starts again with the first. An account waiting for a person to sign in again is passed over while another can be read, and the pull is refused with its sign-in link only when none can; one that Google refuses (Google Health not set up, a limit before anything was read) answers no records and is tried again next round, unless it is the only account, whose failure is the pull's. A pull that fails keeps the account's place where it was. With no account listed, connect's default account is asked, so its own sign-in link reaches the layer.

**The cursor.** The pull asks for no change notifications: the API sends them only to a subscriber at a public HTTPS endpoint (`projects.subscribers`), which the engine does not have. So for each account two things go on side by side, one request at a time within `requestsPerPull`. A pass reads days again one day at a time, newest first, every type in turn and then the day's total calories, and declares each type's day it read whole in one answer in `complete`, so what Google deleted is deleted in the layer. It reads from tomorrow (UTC) back to the last `rereadDays` days, or back to the last day the previous pass read when that is earlier: after a pause, such as weeks waiting for a sign-in, every day in between is read, a day at a time across pulls. Once a day it reaches back `lateDays` instead, for data uploaded late. A day of a type that does not fit in what is left of an answer is read again from its start in the next one; a type's day with more than 5000 points never fits, so it is read a page at a time and not declared (its deletions do not reach the layer). The backfill walks each type back through history from the first pass's first day, newest first, with no lower bound but `backfillFrom`, so months without data cost one request; total calories are rolled up 14 days a request down to the oldest day any type had a point. Every list and roll-up follows Google's page token to the end, even past an empty page. `more` is true while a pass is under way or history is left. A pull that Google rate-limits after some progress keeps what it read and goes on from there next time; a refused page token reads that stretch again from its start.

**What a pass still misses.** Data that reaches Google Health more than `lateDays` days after the day it belongs to, once that day's passes are done, is never read, nor is a deletion of it: raise `lateDays` for a tracker that syncs rarely. A pass costs at least a request per type and day (25 a day: 24 types and the total calories), so a long pause takes many pulls to catch up. A type's day is declared whole only when all its pages fit in one answer: a day of more than 5000 points, or one needing more pages than `requestsPerPull` (only with a small `pageSize`), is read but never declared, so deletions on it do not reach the layer.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Google refused the sign-in even after renewing it, or the Google Health service the function goes through (the everyday one, or an opt-in one such as `google-health-heart-rhythm`) is not turned on for the account | A person opens its `sign_in_url` |
| `HealthNotSetUp` | The Google account has never set up Google Health (Google's `ACCOUNT_NOT_LINKED`) | The person opens `set_up_url` in a browser signed in to that account |
| `RateLimited` | Google Health answered 429: by default 300 requests a minute per person, 150 for an app Google has not verified | Wait `retry_after_seconds` when given, else a minute |
| `ServiceUnavailable` | Google or connect could not be reached; for `exercises::route`, iii's storage worker did not keep the route (`service: "storage"`) | Try again later; for a route, run the storage worker with the bucket `GOOGLE_HEALTH_ROUTE_BUCKET` names |
| `RouteTooLarge` | A workout's route is over the 10 MiB iii's storage worker takes in one call; nothing was kept | `partial: false` leaves out the points without a position |
| `ServiceRefused` | Google answered with another error: 403 for a type outside the scopes granted, 400 for a bad range, page token, exercise type, mood or symptom name, or a value out of range, 404 for an id it does not know | Read its `status` and `reason` |
| `UnexpectedAnswer` | Google answered in a shape this worker does not read; the reason names the fields, never their values | Report it |

A refusing function fails with the health layer's `NotOffered`: `provider` `google-health`, the `capability`, its `reason` and the `route` that does reach it.

`google-health::health::pull` answers a failure as `PullRefused` with a reason the `health` worker shows; a refused sign-in carries connect's free-form `sign_in_url`. `HealthNotSetUp` carries its fixed `set_up_url` and also mirrors it to `sign_in_url` for existing readers.

## Permissions

Reads, those behind an opt-in service included, and the refusals of reads change nothing, so agents may call them without approval. The rest need approval: `google-health::exercises::route`, which writes a new object into iii's storage worker, and every refusal declared as a write or a send (the ten logs, `::data-points::delete`, `::data-points::edit`, `::settings::set`, `::goals::set`, `::devices::set`, `::time-zone::set`, `::export::start`, `::account::delete`, `::changes::watch`, and the sends `::friends::send`, `::community::post`, `::sharing::set`, which belong in the deployment's approval-gate `always_ask`, as the two deletions, marked `deletes_for_good`, do). Each of those refuses with `NotOffered` and sends nothing to Google. `google-health::health::pull` is internal: agents call `health::sync`. `google-health::on-config-change` is the settings reload hook: the engine calls it, agents may not.

So once a person turns an opt-in service on, an agent reads its data without asking: with `google-health-cycle`, periods and ovulation tests; with `google-health-mind`, moods, symptoms and mindfulness sessions; with `google-health-heart-rhythm`, ECG readings and irregular-rhythm notifications. Whether those stay open to agents, or go into the deployment's approval-gate `always_ask`, is the deployment's decision.

## Observability

Function payloads stay out of the engine's traces (`III_DISABLE_TRACE_PAYLOADS`). A pull's wide event carries `pull`: the account read, requests, records per data type, points that gave no record counted by why (`skipped`: `no_payload`, `no_time`, `no_value`), windows declared, types still backfilling, whether it was rate-limited, and whether the cursor was new, read or unreadable; and `accounts`: the names of the accounts ready and waiting. An account passed over is `pull.passed_over`, its place among the ready accounts, not its name again. Google Health's own functions carry the data type and counts; a route its count of trackpoints, never where it was kept or its size; a refusal, a log's included, its function. Every request carries the account's name, the service it went through and the status Google answered. No event carries a value, a day or time measured, a position, a device's name or a user id.

## Files

| File | For |
| --- | --- |
| `src/service.ts`, `src/routes.ts` | How Google Health is reached: the everyday service and each opt-in one, with their scopes; which service and API version each data type goes through, and which write-only scope a log of it would need |
| `src/contracts.ts`, `src/points.contracts.ts`, `src/failures.ts` | The functions' contracts, the data point they answer, and the failures beyond connect's |
| `src/writes.contracts.ts`, `src/writes.ts` | The logs of measurements, workouts and nights, which refuse, and the requests they would send |
| `src/logs.contracts.ts`, `src/logs.ts` | The logs of food, water, periods, ovulation tests, moods, symptoms and mindfulness, the requests they would send, and every log's refusal |
| `src/extras.contracts.ts`, `src/extras.ts`, `src/storage.ts` | ECG, rhythm notifications, a workout's route into iii's storage, settings and profile |
| `src/refusals.contracts.ts`, `src/refusals.ts` | What the API does not offer, and deleting or editing a point and changing settings, which this worker has not run against a real account, each with its reason, its route and the effect it would have |
| `discovery/` | Google's discovery documents of v4 and v4beta, revision 20261210, which `tests/discovery.test.ts` holds the worker to |
| `src/google.ts` | One request through connect, with Google's errors read; listing points and daily roll-ups |
| `src/types.ts`, `src/points.ts` | Google Health's data types and their day filters; reading one point |
| `src/records.ts`, `src/sessions.ts`, `src/wear.ts` | Points in the layer's shapes: samples and days, nights and workouts, wear time |
| `src/accounts.ts` | Which account a pull reads |
| `src/cursor.ts`, `src/steps.ts`, `src/pull.ts` | The health pull: its cursor per account, its one-request steps, and the loop with its failures |
| `src/pass.ts`, `src/backfill.ts`, `src/batch.ts` | The pass over recent days a day at a time, the backfill through history, and what one answer holds |
| `src/reads.ts` | Google Health's own reads |
| `src/settings.ts` | What a person tunes |
| `tests/` | The functions against a stand-in for connect with a fake Google Health, on a clock fixed at one instant; the pull driven with `drainPull` from `health/testing` as the layer drives it |
| `live/` | Fakes of Google Health's reading and writing services, every opt-in one included, for proving the worker on a local engine with `packages/google-suite/live/stand-in.ts`, which loads them from here as it does every Google worker's `live/fake.ts` |
