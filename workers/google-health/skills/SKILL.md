---
name: google-health
description: >-
  Reads a person's Google Health data: what their Fitbit or Pixel Watch recorded (steps, heart rate, HRV, SpO2, sleep stages, workouts, weight) and what reached Google Health from Health Connect or Apple Health, point by point with its source, reconciled, or added up per day, plus their paired devices. Use it when a person asks about their Fitbit or Google Health data in Google's own terms, or whether their Apple Health history arrived in Google Health; for health across sources, use the health worker, which this one feeds.
---

# google-health

This worker reads the Google Health API, for any Google account a person connected through `connect` with Google Health turned on; the worker holds no token. A person can connect several Google accounts and give each a name, such as `me` and `partner`. Every function takes that name as `account`, and uses the default account when it is left out.

It does two jobs. It is the Google Health source of the `health` layer, which calls `google-health::health::pull` on its own schedule. And it keeps Google Health's own view reachable under its own name: any data type point by point with the platform, app and device that wrote it, Google's reconciled stream, daily roll-ups and paired devices.

It needs `connect` running on the same engine, the suite's Google app set up for Google Health by whoever runs the engine, and at least one connected account.

## When to Use

- A person asks how they slept, how active they were, or about trends across devices: `health::sleep::list` and the other `health` functions first; they have this worker's data.
- A person asks about a Google Health number in Google's own terms, or a type the layer has no kind for: `google-health::data-points::list` with the `data_type` and the days.
- A person wants a day's total as the Google Health app shows it (steps, calories, distance): `google-health::daily::roll-up`, or `google-health::data-points::reconcile` for the merged points.
- A person asks whether their Apple Health data reached Google Health, or how far back it goes: `google-health::origins::list` and look for platform `HEALTH_KIT`; in the layer, `health::coverage` with `provider: "google-health"`, sources whose app starts with `health_kit/`.
- A person asks which Fitbit devices they have or whether one needs charging: `google-health::devices::list`.
- Data seems missing from the health layer: `health::sync` with `providers: ["google-health"]`, not `google-health::health::pull`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in or turn Google Health on.
- A function fails with `HealthNotSetUp`: give the person its `set_up_url`, to open signed in to that Google account.

## Boundaries

- It only reads. It cannot log food, add a weigh-in or change a device.
- It cannot connect an account: a person signs in on connect's page. Never ask for a Google password.
- It reads activity and fitness, health metrics and measurements, and sleep. Nutrition, hydration, cycle tracking, moods, symptoms, blood glucose and ECG are outside its scopes: Google answers 403 (`ServiceRefused`).
- The Daily Readiness score, the sleep score and the stress management score are not in the Google Health API: this worker cannot read them.
- The Google Health iOS app copies only three months of Apple Health history from when it was connected. Older Apple Health data is not in Google Health; say so rather than calling it missing.
- `google-health::daily::roll-up` takes at most 90 days, 14 for heart-rate, active-minutes, total-calories and calories-in-heart-rate-zone: ask in pieces.
- The health layer gets data uploaded to Google Health up to the `lateDays` setting (7 unless changed) after the day it belongs to; later uploads stay out of the layer, and `google-health::data-points::list` still reads them.
- `RateLimited` means Google's 300 requests a minute per person: wait `retry_after_seconds`, or a minute.
- Lists page with `next_page_token`: pass it back as `page_token` to read on. `google-health::origins::list` stops at the `requestsPerPull` setting; `complete: false` and `stopped` say where.
- Points from different platforms (`FITBIT`, `HEALTH_KIT`, `HEALTH_CONNECT`) can cover the same minutes: do not add them up; use the reconciled stream or the roll-up for one number.
- Fitbit's active zone minutes count a cardio or peak minute twice; say so when comparing them with other sources' active minutes.

## Functions

- `google-health::health::pull` — records changed since a cursor, in the health layer's shapes; the `health` worker calls it, call `health::sync` instead.
- `google-health::identity::get` — the account's Google Health user id and old Fitbit user id; a quick check that Google Health is set up.
- `google-health::devices::list` — paired Fitbit trackers and scales, with model, battery and last sync.
- `google-health::data-points::list` — one data type's points between two days, newest first, each with its source and Google's own fields.
- `google-health::data-points::reconcile` — one data type's points with overlapping sources merged, as the Google Health app shows them.
- `google-health::daily::roll-up` — a data type added up per day as Google counts it, such as steps' `countSum`.
- `google-health::origins::list` — which platforms, apps and devices wrote points of some types, with counts and first and last time seen.

Do not call `google-health::on-config-change`: the engine calls it when the settings change.
