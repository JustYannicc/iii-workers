---
name: withings
description: >-
  Reads a person's Withings data: sleep from a Sleep Analyzer or Sleep Rx mat or a watch (stages, score, heart and breathing rate, snoring, minute by minute), weight and body composition, blood pressure, temperature, ECGs, activity days, workouts, goals and devices. Use it when a person asks about their Withings sleep, weight, heart or measurements in Withings' own terms; for health across sources, use the health worker, which this one feeds. Connect offers no Withings sign-in, so no account can be connected and every function says so.
---

# withings

This worker reads Withings, for any Withings account a person connected by signing in through `connect`; the worker holds no token. A person can connect several accounts and give each a name, such as `me` and `partner`. Every function takes that name as `account`, and uses the default account when it is left out.

It does two jobs. It is the Withings source of the `health` layer, which calls `withings::health::pull` on its own schedule. And it keeps what only Withings has reachable under its own name: every measure type, heart rate zones, ECGs, a night at full resolution.

**No Withings account can be connected.** Connect cannot make Withings' token request or tell who signed in from its answer, so connect offers no Withings sign-in and every function that would ask Withings fails with `SignInNotOffered`, saying so, and nothing is sent. Tell the person that plainly; do not send them to sign in, and do not retry.

## When to Use

- A person asks how they slept, or about sleep trends across devices: `health::sleep::list` from the `health` worker first; it has this worker's nights.
- A person asks about a Withings number the layer has no kind for (snoring, breathing disturbances, apnea-hypopnea index, sleep latency, wake-ups): `withings::sleep::list` for the nights between two days.
- A person wants one night in detail, such as when their heart rate peaked: `withings::sleep::series` with the night's `start` and `end` from `withings::sleep::list` (at most 24 hours).
- A person asks about weight, body fat, blood pressure, pulse wave velocity, vascular age, ECG intervals, standing heart rate or a Body Scan's nerve health: `withings::measures::list`, narrowed with `types` (1 weight, 6 fat ratio, 9 and 10 blood pressure, 11 heart rate, 91 pulse wave velocity, 155 vascular age, 167 nerve health score).
- A person wants to know when their Withings data changes: `health::changes::list`, or observe `health::on-changed`; `withings::changes::watch` refuses.
- A person asks about their ECGs or an AFib result: `withings::heart::list`; one trace: `withings::heart::get` with its `signal`.
- A person says a weigh-in marked unsure (`attrib` 1) is or is not theirs: `withings::measures::confirm` with the group's `id` and `theirs`. It changes their record, so it asks for approval.
- A person asks about steps, activity or heart rate zones per day: `withings::activity::list`; a day minute by minute: `withings::intraday::get`.
- A person asks about runs, rides or other workouts: `withings::workouts::list`; their goals: `withings::goals::get`.
- A person asks which Withings devices they have or whether one needs charging: `withings::devices::list`.
- Data seems missing from the health layer: `health::sync` with `providers: ["withings"]`, not `withings::health::pull`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- It reads, and makes one change: `withings::measures::confirm`. Withings' API takes no measurement and sets no goal from an app; `withings::measures::add` and `withings::goals::set` fail with `NotPossible` saying so.
- The Health Improvement Score, Readiness, the other scores, a sleep score's parts and a workout's route are only in Withings' own app: their functions fail with `NotOffered`, whose `route` names that app. Programs, coaching, sharing with someone, an archive of the account and reminders are Withings' app's alone: theirs fail with `NotPossible`. A night's score itself is `sleep_score` in `withings::sleep::list`.
- It cannot connect an account: a person signs in on connect's page. Never ask for a Withings password.
- Lists by day (`from`, `to`) take days in the account's own time zone; `withings::sleep::series` and `withings::intraday::get` take moments and at most 24 hours (`RangeRefused` otherwise: ask one day at a time).
- Some of a night's fields (its score among them) need the app's Withings plan to include them; without it they are absent, not zero. Say so rather than reporting them as missing data.
- `WithingsRefused` with status 601 is Withings' rate limit, shared by every account: wait a minute before trying again.
- Lists page with `more` and `offset`: pass `offset` back to read on.
- Data Withings imported from another app (such as Google Fit) comes back with that app's tracker as its device; do not add it to Withings' own device's numbers.

## Functions

- `withings::devices::list` — the account's devices, with model, battery and when each last sent data.
- `withings::measures::list` — measure groups between two moments, every type decoded (`types` narrows them).
- `withings::measures::confirm` — answer whether a group the scale could not attribute is the person's; needs approval.
- `withings::activity::list` — activity per day and device between two days.
- `withings::intraday::get` — activity at full resolution, at most 24 hours.
- `withings::sleep::list` — nights between two days with every number Withings gives.
- `withings::sleep::series` — one night's states and minute-by-minute heart rate, breathing, snoring, HRV and movement, at most 24 hours.
- `withings::workouts::list` — workouts between two days, with category and numbers.
- `withings::heart::list` — ECG recordings with their AFib result, and a BPM Core's blood pressure and stethoscope result.
- `withings::heart::get` — one ECG's trace in microvolts.
- `withings::goals::get` — the person's steps, sleep and weight goals.
- `withings::health-improvement-score::get` — refuses with `NotOffered`: only in Withings' own app.
- `withings::readiness::get` — refuses with `NotOffered`: only in Withings' own app.
- `withings::scores::list` — refuses with `NotOffered`: Withings' other scores are only in its own app.
- `withings::sleep-score::get` — refuses with `NotOffered`: a sleep score's parts are only in Withings' own app.
- `withings::programs::list` — refuses with `NotPossible`: programs live in Withings' app.
- `withings::coaching::list` — refuses with `NotPossible`: coaching lives in Withings' app.
- `withings::measures::add` — refuses with `NotPossible`: Withings' API takes no measurement.
- `withings::goals::set` — refuses with `NotPossible`: Withings' API sets no goal.
- `withings::workouts::route` — refuses with `NotOffered`: a workout's map is only in Withings' own app.
- `withings::changes::watch` — refuses with `NotOffered`: changes reach workers through `health::changes::list` and `health::on-changed`.
- `withings::shares::create` — refuses with `NotPossible`: sharing with a doctor or family member is done in Withings' app.
- `withings::data-export::create` — refuses with `NotPossible`: Withings' API makes no archive; the reads return the data.
- `withings::reminders::set` — refuses with `NotPossible`: reminders are set in Withings' app.

`withings::health::pull` is the `health` worker's; call `health::sync` instead. Do not call `withings::on-config-change`: the engine calls it when the settings change.
