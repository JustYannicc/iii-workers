---
name: withings
description: >-
  Reads a person's Withings data: sleep from a Sleep Analyzer or Sleep Rx mat or a watch (stages, score, heart and breathing rate, snoring, minute by minute), weight and body composition, blood pressure, temperature, activity days, workouts and devices. Use it when a person asks about their Withings sleep, weight or measurements in Withings' own terms; for health across sources, use the health worker, which this one feeds.
---

# withings

This worker reads Withings, for any Withings account a person connected by signing in through `connect`; the worker holds no token. A person can connect several accounts and give each a name, such as `me` and `partner`. Every function takes that name as `account`, and uses the default account when it is left out.

It does two jobs. It is the Withings source of the `health` layer, which calls `withings::health::pull` on its own schedule. And it keeps what only Withings has reachable under its own name: every measure type, heart rate zones, a night at full resolution.

It needs `connect` running on the same engine, a Withings app set up there by whoever runs the engine, and at least one connected account.

## When to Use

- A person asks how they slept, or about sleep trends across devices: `health::sleep::list` from the `health` worker first; it has this worker's nights.
- A person asks about a Withings number the layer has no kind for (snoring, breathing disturbances, apnea-hypopnea index, sleep latency, wake-ups): `withings::sleep::list` for the nights between two days.
- A person wants one night in detail, such as when their heart rate peaked: `withings::sleep::series` with the night's `start` and `end` from `withings::sleep::list` (at most 24 hours).
- A person asks about weight, body fat, blood pressure, pulse wave velocity, vascular age or ECG intervals: `withings::measures::list`, narrowed with `types` (1 weight, 6 fat ratio, 9 and 10 blood pressure, 91 pulse wave velocity, 155 vascular age).
- A person asks about steps, activity or heart rate zones per day: `withings::activity::list`; a day minute by minute: `withings::intraday::get`.
- A person asks about runs, rides or other workouts: `withings::workouts::list`.
- A person asks which Withings devices they have or whether one needs charging: `withings::devices::list`.
- Data seems missing from the health layer: `health::sync` with `providers: ["withings"]`, not `withings::health::pull`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- It only reads. It cannot add a measurement, edit a night or change a device's settings.
- It cannot connect an account: a person signs in on connect's page. Never ask for a Withings password.
- Lists by day (`from`, `to`) take days in the account's own time zone; `withings::sleep::series` and `withings::intraday::get` take moments and at most 24 hours (`RangeRefused` otherwise: ask one day at a time).
- A night's score, heart and breathing rate, snoring and HRV need a paid Withings API plan; without it those fields are absent, not zero. Say so rather than reporting them as missing data.
- The Health Improvement Score, Readiness, the sleep score's sub-scores, programs and coaching are not in Withings' API: this worker cannot read them.
- `WithingsRefused` with status 601 is Withings' rate limit, 120 requests a minute for every account together: wait a minute before trying again.
- Lists page with `more` and `offset`: pass `offset` back to read on.
- Data Withings imported from another app (such as Google Fit) comes back with that app's tracker as its device; do not add it to Withings' own device's numbers.

## Functions

- `withings::health::pull` — records changed since a cursor, in the health layer's shapes; the `health` worker calls it, call `health::sync` instead.
- `withings::devices::list` — the account's devices, with model, battery and when each last sent data.
- `withings::measures::list` — measure groups between two moments, every type decoded (`types` narrows them).
- `withings::activity::list` — activity per day and device between two days.
- `withings::sleep::list` — nights between two days with every number Withings gives.
- `withings::sleep::series` — one night's states and minute-by-minute heart rate, breathing, snoring, HRV and movement, at most 24 hours.
- `withings::workouts::list` — workouts between two days, with category and numbers.
- `withings::intraday::get` — activity at full resolution, at most 24 hours.

Do not call `withings::on-config-change`: the engine calls it when the settings change.
