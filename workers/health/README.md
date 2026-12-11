# health

A person's health and body data from every source as one set of primitives: kinds of measurement with one unit each, samples, daily summaries, nights of sleep with stages, workouts, and what changed since a cursor. Sources sit behind it: [`withings`](https://github.com/JustYannicc/iii-workers/tree/main/workers/withings) and [`google-health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-health) are pulled on a schedule, and [`apple-health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/apple-health) or a phone client push records in. Everything is kept in the engine's database, so reading never calls a vendor and history is there however far back it was recorded.

iii ships no health layer, so this is one, built the way iii's own layers take backends: a source is a worker that serves `<provider>::health::pull`, as a judge provider serves `judge-<name>::evaluate`.

## Install

```sh
iii call compose::add worker=database
iii call compose::add worker=cron
iii call compose::add worker=health
iii call compose::add worker=withings        # a source; needs connect
iii call compose::add worker=google-health   # a source; needs connect
iii call compose::add worker=apple-health    # a one-time import
```

It needs iii's `database` worker with a SQLite connection named `health`, and `cron` and `state` for its schedule:

```yaml
# the database worker's configuration
databases:
  health:
    url: sqlite:./data/health/health.db
history_max_entries: 0
```

**Run that database worker with `III_DISABLE_TRACE_PAYLOADS=1` in its environment.** iii's SDKs copy each function's input and output into the engine's traces unless that is set in the process that serves the function. This worker sets it for itself, but its statements, with every value in their parameters, and the rows that answer them pass through the database worker's functions too. Under Compose:

```yaml
database:
  worker: package://database
  environment:
    III_DISABLE_TRACE_PAYLOADS: "1"
```

## Quickstart

```sh
iii call health::ingest provider=scale records='[{"type":"sample","key":"w1","kind":"weight","start":"2026-12-10T07:00:00+01:00","value":158.7,"unit":"lb"}]'
# { "received": 1, "changed": 1, "refused": [], "cursor": 1 }

iii call health::daily::list kinds='["weight"]' from=2026-12-10 to=2026-12-10
# { "days": [ { "date": "2026-12-10", "kind": "weight", "unit": "kg", "value": 71.98, "source": 1, "sources": [ … ] } ] }

iii call health::changes::list after=0
# { "changes": [ { "seq": 1, "type": "sample", "kind": "weight", "date": "2026-12-10", "source": 1, "key": "w1", "deleted": false } ], "cursor": 1, "more": false }

iii call health::sync
# { "pulled": [ { "provider": "withings", "status": "done", … }, { "provider": "google-health", "status": "failed", "reason": "…", "sign_in_url": "…" } ], "cursor": 1 }
```

## Configuration

Entry `health` in iii's configuration worker. Change it with `configuration::set`; the next call uses the new value.

| Setting | Default | What it does |
| --- | --- | --- |
| `providers` | `withings`, `google-health` | The sources pulled, each `{ provider, account? }`: a worker serving `<provider>::health::pull`, and the connect account there (the default when left out). |
| `sync_every_minutes` | `60` | How often each source is pulled. The schedule looks every 15 minutes; `0` stops it. |
| `pages_per_sync` | `20` | Most pulls of one source in one sync. A source with years of history goes on at the next sync. |
| `priority` | mat and scale first for sleep and body, the band first for activity and heart | Per kind, or `sleep`, `workout`, `default`: the providers a day's value is taken from, first wins. |
| `time_zone` | `UTC` | The IANA zone a record is placed in when it names no offset and no zone. Set it to where the person lives. |
| `sleep_need_minutes` | `480` | How much sleep the person needs a night. `health::sleep::stats` counts debt against it; one place for every consumer (a score, briefings, an evening routine). |
| `sleep_repay_ratio` | `0.7` | How much of a night's extra sleep repays debt. |
| `sleep_repay_cap_minutes` | `60` | The most one night can repay. |
| `page_size` | `1000` | How many samples or changes one page holds unless the caller says. |

## The shape of the data

- **Kinds.** `health::kinds::list` names them: steps, distance, floors, active and basal and total energy, active minutes, heart rate, resting and walking heart rate, HRV as RMSSD and as SDNN (Apple's) kept apart, SpO₂, respiratory rate, body and skin temperature and its nightly deviation, weight, height, body fat, fat, lean, muscle, bone and water mass, blood pressure, blood glucose, VO₂ max, mindful minutes, tooth brushing, wear time. Each has one unit; a source may hand a value in any unit its kind lists (lb, km, mi, kJ, °F, a ratio for a percentage), and it is converted once, here.
- **Samples** are a value over an interval or at a moment. **Daily records** are a source's own count of a day (Withings' daily steps, Apple's activity rings); for that source and day they win over adding up its samples.
- **Sleep** is a session with spans of stages (awake, light, deep, REM, asleep where the source does not tell stages apart, in bed, out of bed) or the source's own seconds per stage, its score, and its own numbers in `details`.
- **Workouts** carry an activity in lowercase words, distance in metres, energy in kcal, steps and heart rate.
- **Sources** are a provider, an account there, and a device or app inside it. The iPhone and the Watch, or the band and the phone, are different sources, so a day never adds two devices' steps together.
- **Days.** Each record keeps the instant in UTC and the offset where it was made, from the source's offset or IANA zone, else the `time_zone` setting. Its day follows from both. Sleep belongs to the day it ended on.
- **Changes.** Every write gives the rows it changed a number from one counter; a deletion keeps the row as a tombstone with a new number. `health::changes::list` with the last cursor lists exactly what changed since, and handing the same records in again changes nothing.

## Derived sleep readings

`health::sleep::stats` gives, for windows of days ending on a date (14 and 90 unless asked), readings derived from each day's chosen nights, so every consumer reads the same numbers against the same sleep need:

- **Debt**, night by night, oldest first: a shortfall against `sleep_need_minutes` adds; a surplus repays at `sleep_repay_ratio`, at most `sleep_repay_cap_minutes` a night; it never goes below zero.
- **Regularity**, 0 to 100: the median absolute deviation of bedtime and of wake time, averaged; 100 minus two thirds of it, so 30 minutes of spread is 80 and 120 is 20.
- **Averages**: minutes asleep and in bed, bedtime and wake time (averaged across midnight), and the sources' own score.

Bed and wake are when sleep began and ended where the source gives spans of stages, else when the session began and ended. A day without a night recorded is counted in `days` but not in `nights`, and adds nothing to the debt.

## No data is not zero

Nothing is filled in. A day no source covered has no entry in `health::daily::list`; a night without a record is absent from `health::sleep::list`. `wear_time` tells a still day (steps 0, worn) from a day the device was not worn, where a source reports it.

## A source

A source is a worker that serves `pullContract("<provider>")` from `health/contracts`: given the cursor it returned last time, it answers records in the shapes above, a new cursor, and whether there is more. A source with no deletion feed re-reads recent days and names them in `complete`: whatever the store kept from that source for those days and did not get again is deleted. Failures are `PullRefused`, with a sign-in link when a person has to act; `health::sync` reports them per source and goes on with the rest.

A source that pushes, such as a phone app, calls `health::ingest` with the same shapes. It is a plain function with a JSON Schema, so a client in any language that can reach the engine calls it; records are matched by `key` per provider and account, so a client that sends a record twice, or retries a batch whose answer it lost, changes nothing.

### What a phone client hands in

The on-device stores (Health Connect on Android) have no server API: only an app on the phone reads them. A client that does:

- calls `health::ingest` with `provider: "health-connect"`, at most 5000 records per call, and sets `III_DISABLE_TRACE_PAYLOADS=1` in its own SDK;
- uses each record's Health Connect id as `key`, its `dataOrigin` package as `origin.app` and its device model as `origin.device`, so records written by the Fitbit app and by the phone itself stay separate sources;
- sends deletions it learns from the Changes API as `{ type: "deleted", of, key }`;
- maps record types to kinds: `StepsRecord` steps, `DistanceRecord` distance, `FloorsClimbedRecord` floors, `ActiveCaloriesBurnedRecord` active_energy, `TotalCaloriesBurnedRecord` total_energy, `BasalMetabolicRateRecord` basal_energy, `HeartRateRecord` (each sample) heart_rate, `RestingHeartRateRecord` resting_heart_rate, `HeartRateVariabilityRmssdRecord` hrv_rmssd, `OxygenSaturationRecord` spo2, `RespiratoryRateRecord` respiratory_rate, `WeightRecord` weight, `HeightRecord` height, `BodyFatRecord` body_fat, `LeanBodyMassRecord` lean_mass, `BoneMassRecord` bone_mass, `BodyWaterMassRecord` body_water, `BloodPressureRecord` both blood_pressure kinds, `BloodGlucoseRecord` blood_glucose, `BodyTemperatureRecord` body_temperature, `SkinTemperatureRecord` skin_temperature_deviation, `Vo2MaxRecord` vo2_max, `MindfulnessSessionRecord` mindful_minutes, `SleepSessionRecord` a sleep record with its stages, `ExerciseSessionRecord` a workout;
- hands in a tooth-brushing session as a `tooth_brushing` sample: start and end, the value in seconds, and the brush's own numbers (coverage, pressure, score) in `details`.

## Observing changes

`health::on-changed` is called after every write that changed something, with the provider, the kinds, the first and last day and the cursors before and after. Observe it to recompute; read what changed with `health::changes::list` from `after`. It never carries a value.

## Failures

- `StoreUnavailable`: the database worker did not answer or refused, with its reason. Nothing was half written: a batch is one transaction.
- `RecordsRefused`: the request itself was wrong (`from` after `to`, a page token that is not one). A record that cannot be kept (a unit its kind does not take, an end before its start, an unknown time zone) is not a failure: it is listed in the answer's `refused` with its place in the batch.
- A source that fails in `health::sync` is `status: "failed"` with its `reason`, and its `sign_in_url` when a person has to sign in.

## Permissions

Reads are open to agents. `health::ingest`, `health::sources::forget` and `health::sync` change the person's record or call their accounts, and need approval. Anything that can reach the engine can call iii's `database` functions on the `health` connection directly; keep the engine where only trusted workers reach it.

## Observability

Each invocation is one wide event with what it did: counts, kinds, providers, statuses. No value, time of a measurement, device or account name is put on one, and the worker keeps its inputs and outputs out of traces.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | Every function's contract, the record shapes, `pullContract` for sources (`health/contracts`) |
| `src/kinds.ts` | The kinds, their units and conversions |
| `src/rows.ts` | Records to rows: units, offsets, days, refusals |
| `src/store.ts` | The SQLite schema, writes with change numbers, the reads |
| `src/write.ts` | One batch kept and announced |
| `src/functions.ts`, `src/read.ts` | The reads, ingest and forget, and what the reads share |
| `src/sleep.ts` | Nights, each day's chosen by priority, and the derived sleep readings |
| `src/sync.ts`, `src/events.ts` | The pull schedule, the change event |
| `tests/` | The layer on a test worker with the database worker played by `node:sqlite` |
