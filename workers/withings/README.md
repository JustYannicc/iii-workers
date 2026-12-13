# withings

Withings sleep mats (Sleep Analyzer, Sleep Rx), scales, blood pressure monitors and watches as functions on the engine, for any Withings account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It is the Withings source of the [`health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/health) layer (`withings::health::pull` hands measurements, activity days, workouts and nights with their stages to it in the layer's shapes), and keeps what only Withings has reachable under its own name: every measure type, heart rate zones, ECGs, a night minute by minute. It holds no token and sends every request through `connect::request`.

**No Withings account can be connected.** Connect cannot make Withings' token request (an extra `action=requesttoken` field, client credentials in the form, an answer wrapped in `{status, body}`, identity from the answer's `userid`), so the worker does not register Withings with connect, connect offers no Withings sign-in, and every function that would ask Withings fails before it does: the pull with `PullRefused`, the others with `SignInNotOffered`, each saying what connect lacks ([Needs from Connect](#needs-from-connect)). The requests are tested against a stand-in for connect, with answers shaped as Withings' API reference shows them; nothing has run against Withings' live service ([Not established](#not-established)).

## Install

```sh
iii call compose::add worker=withings worker=connect worker=health
```

`health` is only needed for the layer; Withings' own functions work with `connect` alone.

## Quickstart

What each answers for a connected account, as the tests' stand-in for connect shows it:

```sh
iii call withings::sleep::list from=2026-12-01 to=2026-12-10
# { "nights": [ { "id": 1000001, "date": "2026-12-10", "device": "Sleep Analyzer", "data": { "total_sleep_time": 18660, "deepsleepduration": 5820, … } } ], "more": false }

iii call withings::measures::list types='[1,6]' start=2026-12-01T00:00:00Z
# { "groups": [ { "id": 101, "date": "…", "device": "Body+", "measures": [ { "type": 1, "name": "weight_kg", "value": 65.75 } ] } ], "more": false }

iii call health::sync providers='["withings"]'
# { "pulled": [ { "provider": "withings", "status": "done", "account": "main", "received": 412, … } ], … }
```

On an engine each of these answers `SignInNotOffered` (the health sync, `status: "failed"` with that reason), since connect offers no Withings sign-in.

## Configuration

Entry `withings` in iii's configuration worker. Change it with `configuration::set`; the next pull uses the new value, without a restart. They shape only `withings::health::pull`.

| Setting | Default | What it does |
| --- | --- | --- |
| `requestsPerPull` | `20` | The most requests one pull sends to Withings |
| `nightsPerPull` | `7` | Nights whose stages one pull reads from Sleep Get (a request each, two for a night over 24 hours) |
| `recentDays` | `3` | Recent days every pull reads again whole and declares complete, so a deletion in Withings reaches the layer; `0` turns it off |
| `backfillFrom` | `""` | The first day an account's first pull reads, `YYYY-MM-DD`; empty for the account's whole history |

```json
{ "id": "withings", "value": { "requestsPerPull": 40 } }
```

Withings limits the requests of the whole app, shared by every connected account; past it, it answers status 601 and the pull stops until the next sync.

### Connecting Withings

This is the flow Withings' sign-in takes. Connect lacks what it needs ([Needs from Connect](#needs-from-connect)), so connect lists no Withings service and refuses `connect::accounts::sign-in service=withings`; the steps say what a working sign-in asks for.

Withings has no app registration on the fly, so whoever runs the engine registers a partner app once:

1. At [developer.withings.com](https://developer.withings.com), create an application in the developer dashboard.
2. Give it the callback URL that `connect::clients::list` shows for Withings, `<public_url>/connect/callback`.
3. Give connect the app on the Accounts page in iii's console: under **Needs an app**, the client ID and its secret, pasted; the console keeps the secret in the secret store with connect as its only reader (`connect::clients::set` is the page's alone).

Then a person opens `<public_url>/connect`, names the account and presses **Connect Withings**, and agrees on Withings' page to `user.info`, `user.metrics` and `user.activity`.

What the app's plan decides: Withings' [Available Health Data](https://developer.withings.com/developer-guide/v3/data-api/all-available-health-data/) page marks the fields that require its Advanced Biomarkers plan, among them sleep metrics; its [API plans](https://developer.withings.com/developer-guide/v3/withings-solutions/withings-api-plans/) page says what each plan includes. A field the app's plan does not include is absent from Withings' answer: the layer gets a night without it, and `withings::sleep::list` leaves it out.

## Functions

Every function but the pull takes `account`, the name of a connected Withings account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `withings::health::pull` | Records changed since a cursor, for one account at a time, in the health layer's shapes; `health` calls it, call `health::sync` instead |
| `withings::devices::list` | The devices on the account, with model, battery and when each last sent data |
| `withings::measures::list` | Measure groups between two moments, every type decoded: body composition, blood pressure, temperature, SpO2, pulse wave velocity, vascular age, ECG intervals, AFib |
| `withings::measures::confirm` | Answers whether a group the scale could not attribute is the person's (Withings' Confirmuser). Writes |
| `withings::activity::list` | Days of activity per device: steps, distance, floors, active time, calories, heart rate zones |
| `withings::intraday::get` | Activity at full resolution over at most 24 hours |
| `withings::sleep::list` | Nights with every number Withings gives |
| `withings::sleep::series` | One night at full resolution (at most 24 hours): its states, and heart rate, breathing rate, snoring, RMSSD, SDNN and movement minute by minute |
| `withings::workouts::list` | Workouts with their category and every number Withings recorded |
| `withings::heart::list` | ECG recordings with their AFib result, and a BPM Core's blood pressure and stethoscope result |
| `withings::heart::get` | One ECG's trace in microvolts |
| `withings::goals::get` | The person's steps, sleep and weight goals |

The rest refuse: what Withings shows only in its own app (four scores, a workout's route) and being told of changes with `NotOffered`, the others with `NotPossible` (the table below says why each).

## What a person sees or does in Withings, and how it is reached here

| In Withings' app | Through the API | Needs another route | Not possible |
| --- | --- | --- | --- |
| Nights: score, stages, durations, heart and breathing rate, snoring | `withings::sleep::list` |  |  |
| A night's graph, minute by minute | `withings::sleep::series` |  |  |
| Weight, body composition, blood pressure, temperature, SpO2, pulse wave velocity, vascular age | `withings::measures::list` |  |  |
| Body Scan's nerve health score (each foot and both), nerve response score and electrochemical skin conductance | `withings::measures::list`, types 158, 159, 167, 196, 229 |  |  |
| Standing heart rate, measured on the scale | `withings::measures::list`, type 11 from a scale |  |  |
| Answer "is this you?" after someone else steps on the scale | `withings::measures::confirm` |  |  |
| Daily steps, distance, floors, calories, heart rate zones | `withings::activity::list` |  |  |
| A day's activity in detail | `withings::intraday::get` |  |  |
| Workouts | `withings::workouts::list` |  |  |
| ECG recordings and their AFib result; the BPM Core's stethoscope result | `withings::heart::list` |  |  |
| An ECG's trace | `withings::heart::get` |  |  |
| Goals: steps, sleep, weight | `withings::goals::get` |  |  |
| Devices and their battery | `withings::devices::list` |  |  |
| Withings' data beside other sources' | `withings::health::pull`, through `health::sync` |  |  |
| The Health Improvement Score |  | `withings::health-improvement-score::get`: Withings' own app |  |
| The Readiness score |  | `withings::readiness::get`: Withings' own app |  |
| The other scores Withings' app shows |  | `withings::scores::list`: Withings' own app |  |
| What a sleep score is made of (duration, depth, regularity, interruptions) |  | `withings::sleep-score::get`: Withings' own app |  |
| A workout's route on a map |  | `withings::workouts::route`: Withings' own app |  |
| Being told when data changes |  | `withings::changes::watch`: `health::changes::list` and `health::on-changed` |  |
| Programs |  |  | `withings::programs::list` |
| Coaching and Withings+ content |  |  | `withings::coaching::list` |
| Add a measurement by hand |  |  | `withings::measures::add` |
| Set a goal |  |  | `withings::goals::set` |
| Share data with a doctor or a family member |  |  | `withings::shares::create` |
| Export all of the account's data |  |  | `withings::data-export::create` |
| Reminders (weigh in, go to bed, measure blood pressure) |  |  | `withings::reminders::set` |

Through the API: 14. Needs another route: 6. Not possible: 7.

**Needs another route**: Withings computes it, or draws it from the phone's GPS, and shows it in its own app, and its public API has no endpoint for it; the only way in for a machine is the app's own signed-in session, which is not a public API and which connect does not hold. The function fails with `NotOffered` (`provider: "withings"`, `route` Withings' own app), and points at what the API does give (a night's `sleep_score` and the durations it weighs are in `withings::sleep::list`). Being told of a change is Withings' Notify, which calls back an address on the internet the app registers with its own secret; the engine has no such address, so `withings::changes::watch` fails with `NotOffered` too, and changes reach other workers through the health layer: after each `health::sync`, `health::changes::list` lists what changed and `health::on-changed` tells the workers that observe it. **Not possible**: there is nothing to read or no way to act through Withings' API: programs and coaching are content its app delivers, sharing with another person, an archive of the account and reminders are its app's alone, and the API takes no measurement and sets no goal from an app. The function fails with `NotPossible`, naming where a person does it instead.

### Writes

Withings' API reference lists these actions that change something; only one is a person's own change an app may make with their sign-in:

- **Measure v2 - Confirmuser** (a group the scale could not attribute is or is not the person's): built, `withings::measures::confirm`, which needs approval.
- **Notify - Subscribe, Update, Revoke** (a callback when data changes): not sent. They register the app's callback address, signed with the app's secret, which connect keeps and does not sign with; `withings::changes::watch` refuses, and the layer polls instead.
- **OAuth 2.0 - Revoke** (end the app's access): left out. It is signed with the app's secret and the person's Withings user id; removing the account in connect (`connect::accounts::remove`) is how a person disconnects here.
- **Device v2 - Enablefeature, Disablefeature; Rawdata v2 - Activate, Deactivate; Survey v2 - Activate, Deactivate; Nudge v2 and Nudgecampaign v2; Dropshipment v2; User v2 - Activate, Link, Unlink, Addtorpm**: left out. They are for Withings' partner programs (remote monitoring, its mobile SDK, shipping devices), signed with the app's secret, not changes a person makes to their own data.

The public API has no write of measurements, goals or notes; adding a measurement and setting a goal are rows above that refuse.

### What the pull hands the layer

| Withings | Layer |
| --- | --- |
| Getmeas: weight, height, fat-free mass, fat ratio, fat mass, blood pressure, heart pulse, temperature (12 and 71), SpO2, skin temperature, muscle mass, hydration, bone mass, VO2max | One `sample` each, key `meas/<grpid>/<type>`, at the group's moment, in the account's zone. A group the device could not tell was this person's (`attrib` 1, someone else on the scale) and a type the layer has no kind for are left out, and counted on the pull's wide event |
| Getactivity: one day per device | `daily` records: `steps`, `distance`, `floors` (elevation), `active_energy` (calories), `total_energy` (totalcalories), `active_minutes` ((moderate + intense) / 60) |
| Getworkouts | `workout`, key `workout/<id>`, its activity from the category (an unknown code is `other`), with the code in `details` |
| Sleep Getsummary and Sleep Get | `sleep`, key `sleep/<id>`, with `stages` from Sleep Get's states, `stage_seconds` from the durations, `score` from `sleep_score`, and every number in `details` |

Every record's `origin.device` is the device by name (`Sleep Analyzer`, `Body+`). Data Withings imported from another app (`brand` 18) is named for that app's tracker, such as `GoogleFit tracker`, so the layer keeps it apart from Withings' own devices and never adds the two up. Withings is metric, so no record names a unit of its own.

**Accounts.** Each answer is for one account, named as connect names it in the answer's `account`. The pull lists the Withings accounts connect has signed in (`connect::accounts::list`) and takes them in turns, in name order: an answer is for the next account of the round; an account with history left goes to the back of the round, so a long backfill of one never holds another back; `more` holds until every account has answered with nothing left, so one `health::sync` reaches every account. An account waiting for a person to sign in again is passed over (connect tells the person); when every account waits, the pull fails with that account's sign-in link. An account removed from connect is dropped from the cursor.

**The cursor** is a JSON string the layer keeps: each account's place, and the accounts still to answer for in this round. An account's place holds, for each of Getmeas, Getactivity, Getworkouts and Getsummary, a `lastupdate` watermark, or the page offset of a sweep under way; a finished sweep's new watermark is when it began, by Withings' clock where it says, ten minutes back. A pull reads a page of each in turn, starting where the last pull's budget ran out, within `requestsPerPull`, keeping room for stages. A page with more records than one answer may hold (the layer takes 5000) is handed in as far as it fits; the sweep stays on that page, same offset and watermark, with how many went in, and the next pull reads it again and hands in the rest. A changed night waits in the cursor (its id and date, never a value) until its stages are read, newest first, `nightsPerPull` a pull; it is never handed in without stages and then again with them, and however many wait (a long backfill), none is dropped. Once every sweep has caught up, a pull reads the last `recentDays` days again by date and declares each type it read whole in `complete`, so what was deleted in Withings is deleted in the layer: Withings has no deletion feed, and `lastupdate` does not see deletions.

## Needs from Connect

Withings signs in in ways connect cannot make. `src/service.ts` describes Withings as far as connect's descriptions reach; the worker does not register it, and it has no identity: an account is known by the name it has in connect. What Withings' token endpoint `POST https://wbsapi.withings.net/v2/oauth2` (Withings' reference, "OAuth 2.0 - Request Access and Refresh Tokens") does that connect does not take:

1. **`action=requesttoken` in the form body**, beside `grant_type`, on the code exchange and on every renewal. Connect sends no field of a service's own on the token request.
2. **The client in the body**: `client_id` and `client_secret` as form fields, not HTTP basic auth.
3. **The answer wrapped in `{ status, body }`**: success is `status` 0, with `userid`, `access_token`, `refresh_token`, `expires_in` (3 hours), `scope` and `token_type` inside `body`; any other `status` is a refusal, with HTTP 200 all the same. Connect does not read a status inside a token answer.
4. **Who signed in is in the token answer**: `body.userid` (Withings' reference: "the unique identifier of the Withings user"), and a public app has no who-am-I to call (`User v2 - Get` answers only Withings' partner SDKs). Connect reads who signed in only from a `GET` answer.
5. **Refresh tokens that rotate**: every renewal answers a new refresh token and the old one stops working.
6. **No PKCE**: Withings documents no `code_challenge` on its consent page nor `code_verifier` on the token request, and connect always sends PKCE ([Not established](#not-established)).

And on the requests the worker sends:

- **A failure that is any `status` but 0.** A description names one failure value, so the worker reads `status` itself and fails with `WithingsRefused`.
- **Refused-token statuses as numbers.** `api.token_refused` with `field: "status"` and `values: ["100", "101", "102", "200", "401"]` works because connect compares a number as its text; the description relies on that.
- **A form-encoded POST.** Withings' reference sends every action as a `POST` form; connect sends a body only as JSON, so the worker sends `GET` with query parameters.

## Not established

Nothing in this worker has run against Withings' live service; the tests answer with shapes taken from Withings' API reference. What only a live call settles is unverified:

- **`GET` with query parameters in place of a form `POST`.** Withings' reference sends every action as a form `POST`; whether it answers the same action sent as `GET` is unverified. That holds for `withings::measures::confirm` too, the one write: whether Withings accepts Confirmuser sent as `GET` is unverified.
- **Connect's PKCE parameters.** Whether Withings accepts or refuses `code_challenge` on its consent page and `code_verifier` on the token request is unverified.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `SignInNotOffered` | No Withings account can be connected: connect lacks what Withings' sign-in needs. Nothing was asked of Withings | Nothing a person can do; connect lacks it ([Needs from Connect](#needs-from-connect)) |
| `AccountNotFound` | No Withings account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Withings refused the sign-in, even after renewing it | A person opens its `sign_in_url` |
| `WithingsRefused` | Withings said no in its answer's `status`: 601 is its rate limit (try again in a minute), others a bad parameter or a timeout | Read its `status` and `reason` |
| `RangeRefused` | A span over 24 hours, or one that ends before it starts, for `withings::sleep::series` or `withings::intraday::get` | Ask for one day at a time |
| `NotOffered` | A score Withings shows only in its own app; `route` names that app | Send the person there |
| `NotPossible` | Withings' public API does not give it and no other route reaches it; `route` says where a person sees or does it | Send the person there |
| `ServiceUnavailable` | Withings or connect could not be reached | Try again in a minute |
| `ServiceRefused` | Withings answered with an HTTP error | Read its `reason` |
| `UnexpectedAnswer` | Withings answered in a shape this worker does not read; the reason names the fields, never their values | Report it |

`withings::health::pull` answers every failure as `PullRefused` with a reason the `health` worker shows: a refused sign-in carries connect's `sign_in_url`; a rate limit says the next sync goes on from the last cursor; `SignInNotOffered` gives its reason.

## Permissions

Reads change nothing, so agents may call them without approval, and so may the reads that refuse. A function that would write or send needs approval, whether it runs or refuses: `withings::measures::confirm`, which changes the person's record in Withings, and the refusing `withings::measures::add`, `withings::goals::set`, `withings::changes::watch`, `withings::shares::create`, `withings::data-export::create` and `withings::reminders::set`. `withings::health::pull` is internal: the `health` worker calls it, and agents reach it through `health::sync`. `withings::on-config-change` is the settings reload hook: the engine calls it, agents may not.

## Observability

Function payloads stay out of the engine's traces (`III_DISABLE_TRACE_PAYLOADS`). A pull's wide event carries `pull`: how many accounts are connected, requests per endpoint, records per type, nights staged, waiting and refused, sweeps still behind, the types declared complete, whether the cursor was new, kept or unreadable, and `dropped`: what it read and left out of the layer, counted by why (`meas_unattributed`, a group someone else may have made; `meas_type_<code>`, a measure type the layer has no kind for; `sleep_state_<code>`, a sleep state with no stage; `sleep_span_empty`; `activity_date`, a day that is no date). Withings' own functions carry `read`: the endpoint and how many items came back. No event carries a value, a day measured, a device id, a user id, an account's records, a time zone, or which measure group a person answered for.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Withings is reached and signs people in, and whether a sign-in is offered |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts and failures |
| `src/answers.ts`, `src/api.ts` | Withings' answers, and one request with its `status` read |
| `src/catalog.ts`, `src/mapping.ts`, `src/time.ts` | Withings' codes in words, and its records in the layer's shapes |
| `src/cursor.ts`, `src/reads.ts`, `src/run.ts`, `src/phases.ts`, `src/pull.ts` | The health pull: its cursor and turns, its pages, its working state, its phases in order, and its failures |
| `src/own.ts`, `src/series.ts`, `src/heart.ts`, `src/person.ts`, `src/shared.ts` | Withings' own reads: by day, at full resolution, heart recordings, goals and the one write, and what they share |
| `src/refused.ts` | What Withings' public API does not give or do, refused with `NotOffered` or `NotPossible` |
| `src/settings.ts` | What a person tunes |
| `tests/` | The functions against a stand-in for connect with answers shaped as Withings' reference shows them, the pull drained with `health/testing`'s `drainPull`, at a fixed moment |
