---
name: google-health
description: >-
  Reads a person's Google Health data: what their Fitbit or Pixel Watch recorded (steps, heart rate, HRV, SpO2, sleep stages, workouts, weight) and what reached Google Health from Health Connect or Apple Health, point by point with its source, reconciled, or added up per day, plus their paired devices; behind services the person turns on one by one, ECG and irregular-rhythm notifications, a workout's route, cycle tracking, moods, symptoms and mindfulness. Logging refuses and names the Google Health app as the route. Use it when a person asks about their Fitbit or Google Health data in Google's own terms, or asks whether their Apple Health history arrived; for health across sources, use the health worker, which this one feeds.
---

# google-health

This worker reaches the Google Health API, for any Google account a person connected through `connect` with Google Health turned on; the worker holds no token. A person can connect several Google accounts and give each a name, such as `me` and `partner`. Every function takes that name as `account`, and uses the default account when it is left out.

It does three jobs. It is the Google Health source of the `health` layer, which calls `google-health::health::pull` on its own schedule, one account at a time. It keeps Google Health's own view reachable under its own name: any data type point by point with the platform, app and device that wrote it, Google's reconciled stream, daily roll-ups and paired devices. What the API does not offer, and the writes this worker has not run against a real account (the ten logs, deleting or editing a point, changing settings), have a function that refuses with the health layer's `NotOffered`, its `reason` and its `route`.

It needs `connect` running on the same engine, the suite's Google app set up for Google Health by whoever runs the engine, and at least one connected account. Beyond the everyday reads, each group of functions needs its own service turned on for the account, which a person does by itself: `google-health-heart-rhythm` (ECG, rhythm notifications), `google-health-location` (routes), `google-health-nutrition` (food and water), `google-health-cycle`, `google-health-mind` (moods, symptoms, mindfulness), `google-health-profile`. A function whose service is off fails with `SignInRequired` and the link that turns it on.

## When to Use

- A person asks how they slept, how active they were, or about trends across devices: `health::sleep::list` and the other `health` functions first; they have this worker's data.
- A person asks about a Google Health number in Google's own terms, or a type the layer has no kind for: `google-health::data-points::list` with the `data_type` and the days.
- A person wants a day's total as the Google Health app shows it (steps, calories, distance): `google-health::daily::roll-up`, or `google-health::data-points::reconcile` for the merged points.
- A person asks whether their Apple Health data reached Google Health, or how far back it goes: `google-health::origins::list` and look for platform `HEALTH_KIT`; in the layer, `health::coverage` with `provider: "google-health"`, sources whose app starts with `health_kit/`.
- A person asks which Fitbit devices they have or whether one needs charging: `google-health::devices::list`.
- A person wants something logged in Google Health (a weigh-in, a workout, a night, food, water, a period, an ovulation test, a mood, symptoms, a meditation): send them to the Google Health app. The ten logs (`google-health::measurements::log` and the rest) refuse with `NotOffered`: this worker has not run one against a real account, could not delete a wrong one, and the pull would carry a wrong one into the health layer.
- A person asks about an ECG or an irregular-rhythm alert: `google-health::ecg::list`, `google-health::rhythm-notifications::list` or `::status`.
- A person wants a run's map: `google-health::exercises::route` with the workout's id from `google-health::data-points::list` of `exercise`; it writes the TCX into iii's storage at a random key and answers where (`bucket`, `key`), read with `storage::getObject`. It is a write and needs approval; the file stays until someone deletes it.
- A person asks about their cycle, moods, symptoms or meditation: `google-health::data-points::list` with `menstrual-period`, `ovulation-test`, `moods`, `symptoms` or `mindfulness-session`.
- A person asks about running form, speed, skin temperature or a high or low heart-rate alert: `google-health::data-points::list` with `speed`, `step-cadence`, `stride-length`, `running-vertical-oscillation`, `skin-temperature-sensors` or `heart-rate-notification` (v4beta).
- A person wants to see their units or stride length: `google-health::settings::get` and `google-health::profile::get`; changing them is in the app (`google-health::settings::set` refuses: this worker has not run it against a real account).
- A person asks for their Readiness, sleep or stress score, their sleep profile, snoring, what they ate, friends, challenges, sharing, an export of everything, deleting their account, or being told when data changes: call the matching refusing function and pass on its reason and route rather than guessing a number or acting another way.
- Data seems missing from the health layer: `health::sync` with `providers: ["google-health"]`, not `google-health::health::pull`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in or turn a Google Health service on.
- A function fails with `HealthNotSetUp`: give the person its `set_up_url`, to open signed in to that Google account.

## Boundaries

- Nothing here writes to Google Health: logging, editing and deleting a point are done in the app. Nothing here has run against Google's live service: the day filters of the reads and the route's TCX answer follow Google's discovery document and are unverified.
- It cannot connect an account: a person signs in on connect's page. Never ask for a Google password.
- Google has no scope that reads nutrition: food and water read back only what this OAuth app logged, and this worker logs nothing; what was eaten otherwise is in the app (`google-health::food::list` refuses with that).
- Mood and symptom names, and exercise types, are Google's own upper-case names; Google refuses one it does not know.
- Mindfulness sessions are only on the API's v4beta, which may change.
- The Daily Readiness score, the sleep score and sleep profile, snore detection, the stress management score, cardio load, goals, Premium and coaching, friends, the community, challenges, sharing, exporting all data, deleting the account, device settings, and changing the time zone or language are not in the Google Health API: their functions always refuse. Deleting or editing a point and changing settings are, and refuse: this worker has not run them against a real account. Being told of changes needs a public HTTPS endpoint the engine does not have; changes reach other workers through `health::changes::list` after each sync.
- Nothing here sends to other people: friends and the community refuse.
- The Google Health iOS app copies only some Apple Health history from before it was connected; `google-health::origins::list` shows where it begins. Older Apple Health data is not in Google Health; say so rather than calling it missing.
- `google-health::daily::roll-up` takes at most 90 days, 14 for heart-rate, active-minutes, total-calories and calories-in-heart-rate-zone: ask in pieces.
- The health layer gets data uploaded to Google Health up to the `lateDays` setting (7 unless changed) after the day it belongs to; later uploads stay out of the layer, and `google-health::data-points::list` still reads them.
- In the layer, an account waiting for a person to sign in is passed over while another is read; `health::sync` names a refusal only when no account can be read.
- `RateLimited` means Google's limit per person (300 requests a minute by default, 150 for an app Google has not verified): wait `retry_after_seconds`, or a minute.
- Lists page with `next_page_token`: pass it back as `page_token` to read on. `google-health::origins::list` stops at the `requestsPerPull` setting; `complete: false` and `stopped` say where.
- Points from different platforms (`FITBIT`, `HEALTH_KIT`, `HEALTH_CONNECT`) can cover the same minutes: do not add them up; use the reconciled stream or the roll-up for one number.
- Fitbit's active zone minutes count a cardio or peak minute twice; say so when comparing them with other sources' active minutes.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `google-health::health::pull` — records changed since a cursor, one account at a time, in the health layer's shapes; the `health` worker calls it, call `health::sync` instead.
- `google-health::identity::get` — the account's Google Health user id and old Fitbit user id; a quick check that Google Health is set up.
- `google-health::devices::list` — paired Fitbit trackers and scales, with model, battery and last sync.
- `google-health::data-points::list` — one data type's points between two days, newest first, each with its id, its source and Google's own fields.
- `google-health::data-points::reconcile` — one data type's points with overlapping sources merged, as the Google Health app shows them; not for moods, symptoms, cycle or heart-rate notifications.
- `google-health::daily::roll-up` — a data type added up per day as Google counts it, such as steps' `countSum`.
- `google-health::origins::list` — which platforms, apps and devices wrote points of some types, with counts and first and last time seen.
- `google-health::measurements::log` — log a weigh-in, body fat or height; always refuses, the person logs it in the app.
- `google-health::exercises::log` — log a workout; always refuses, the person logs it in the app.
- `google-health::sleep::log` — log a night; always refuses, the person logs it in the app.
- `google-health::settings::get` — units, time zone, language, how stride is set.
- `google-health::profile::get` — age, member since, stride lengths.
- `google-health::ecg::list` — ECG readings with Google's classification and waveform.
- `google-health::rhythm-notifications::list` — irregular-rhythm (possible AFib) notifications.
- `google-health::rhythm-notifications::status` — whether irregular-rhythm checks are set up and on.
- `google-health::exercises::route` — a workout's GPS route as TCX, written into iii's storage; answers its bucket, key and trackpoint count; a write, over 10 MiB `RouteTooLarge`.
- `google-health::food::log` — log something eaten; always refuses, the person logs it in the app.
- `google-health::water::log` — log something drunk; always refuses, the person logs it in the app.
- `google-health::periods::log` — log a period; always refuses, the person logs it in the app.
- `google-health::ovulation-tests::log` — log an ovulation test; always refuses, the person logs it in the app.
- `google-health::moods::log` — log moods; always refuses, the person logs it in the app.
- `google-health::symptoms::log` — log symptoms; always refuses, the person logs it in the app.
- `google-health::mindfulness::log` — log a mindfulness session; always refuses, the person logs it in the app.
- `google-health::food::list` — what was eaten and drunk; not in the API, always refuses.
- `google-health::time-zone::set` — time zone, language, automatic stride; not in the API, always refuses.
- `google-health::readiness::get` — the Daily Readiness score; not in the API, always refuses.
- `google-health::sleep-score::get` — the sleep score; not in the API, always refuses.
- `google-health::stress-score::get` — the stress management score and Body Response; not in the API, always refuses.
- `google-health::cardio-load::get` — cardio load and target load; not in the API, always refuses.
- `google-health::goals::set` — daily goals; not in the API, always refuses.
- `google-health::coaching::get` — Premium programs, the coach, badges; not in the API, always refuses.
- `google-health::devices::set` — a device's alarms, notifications or firmware; not in the API, always refuses.
- `google-health::sleep-profile::get` — the sleep profile; not in the API, always refuses.
- `google-health::snore::get` — snore and noise detection; not in the API, always refuses.
- `google-health::friends::list` — friends and the leaderboard; not in the API, always refuses.
- `google-health::friends::send` — cheer, message or invite a friend; not in the API, always refuses.
- `google-health::community::post` — post in the community; not in the API, always refuses.
- `google-health::challenges::list` — challenges and adventures; not in the API, always refuses.
- `google-health::sharing::set` — share data with family or others; not in the API, always refuses.
- `google-health::export::start` — export all data; not in the API, always refuses.
- `google-health::account::delete` — delete all data or the account; not in the API, always refuses.
- `google-health::data-points::delete` — delete a logged point; in the API, not run against a real account here, always refuses.
- `google-health::data-points::edit` — edit a logged point; in the API, not run against a real account here, always refuses.
- `google-health::settings::set` — change units and stride lengths; in the API, not run against a real account here, always refuses.
- `google-health::changes::watch` — be told when data changes; needs a public HTTPS endpoint, always refuses.

Do not call `google-health::on-config-change`: the engine calls it when the settings change.
