# health

A person's health and body data from every source as one set of primitives: kinds of measurement with one unit each, samples, daily summaries, nights of sleep with stages, workouts, and what changed since a cursor. Sources sit behind it: a worker that serves `<provider>::health::pull` is pulled on a schedule, and a worker that pushes (an import, a phone client) calls `health::ingest`. Everything is kept in the engine's database, so reading never calls a vendor and history is there however far back it was recorded.

iii ships no health layer, so this is one, built the way iii's own layers take backends: a source serves `<provider>::health::pull` and the layer finds it by that id in the engine's function list, as iii's `judge` finds its providers.

## Install

```sh
iii call compose::add worker=database
iii call compose::add worker=cron
iii call compose::add worker=health
```

It needs iii's `database` worker with a SQLite connection named `health`, and `cron` for its schedule:

```yaml
# the database worker's configuration
databases:
  health:
    url: sqlite:./data/health/health.db
history_max_entries: 0
```

**Run that database worker with `III_DISABLE_TRACE_PAYLOADS=1` in its environment.** iii's SDKs copy each function's input and output into the engine's traces unless the process that serves the function says not to. Health keeps its own payloads out, but its statements, with every value in their parameters, and the rows that answer them pass through the database worker's functions too. Under Compose:

```yaml
database:
  worker: package://database
  environment:
    III_DISABLE_TRACE_PAYLOADS: "1"
```

Health checks this when it starts: it sends one query with a random marker as its parameter and reads the trace of that query back. If the marker is in it, health stops, saying the database worker must be started with the variable. If the engine keeps no trace to read (no memory exporter), it says it could not tell and starts. The probe goes through the `health` connection itself, so it stays right if the database worker later keeps payloads out per connection instead of per process.

## Quickstart

From a worker that hands records in (the engine names the calling worker as their provider):

```sh
iii call health::ingest records='[{"type":"sample","key":"w1","kind":"weight","start":"2026-12-10T07:00:00+01:00","value":158.7,"unit":"lb"}]'
# { "received": 1, "changed": 1, "refused": [], "cursor": 1 }

iii call health::daily::list kinds='["weight"]' from=2026-12-10 to=2026-12-10
# { "days": [ { "date": "2026-12-10", "kind": "weight", "unit": "kg", "value": 71.98, "source": 1, "sources": [ … ] } ] }

iii call health::changes::list after=0
# { "changes": [ { "seq": 1, "type": "sample", "kind": "weight", "date": "2026-12-10", "source": 1, "key": "w1", "deleted": false } ], "cursor": 1, "more": false }

iii call health::sync
# { "pulled": [ { "provider": "example", "status": "done", … } ], "cursor": 1 }
```

## Configuration

Entry `default-health` in the default Compose namespace (`health` when started directly). Change it with `configuration::set`; the next call uses the new value. No setting chooses which function the layer calls: its sources are the workers on the engine that serve `<provider>::health::pull`.

| Setting | Default | What it does |
| --- | --- | --- |
| `sync_every_minutes` | `60` | How often each source is pulled. The schedule looks every 15 minutes and pulls a source at the first look after this long since its last pull; `0` stops it, and `health::sync` still pulls when called. |
| `pages_per_sync` | `20` | Most pulls of one source in one sync. A source with years of history goes on at the next sync. |
| `priority` | none | Per kind, or `sleep`, or `default` for the rest: the providers (a source's worker name) a day's value is taken from, first wins, such as `{"sleep": ["a-mat"], "steps": ["a-band"]}`. Unranked, a source's own figure for the day wins, then the source with the most samples. |
| `time_zone` | `UTC` | The IANA zone a record is placed in when it names no offset and no zone. Set it to where the person lives. Records kept before a change stay on their day; a name that is no zone counts as UTC. |
| `sleep_need_minutes` | `480` | How much sleep the person needs a night. `health::sleep::stats` counts debt against it; one place for every consumer (a score, briefings, an evening routine). |
| `sleep_repay_ratio` | `0.7` | How much of a night's extra sleep repays debt. |
| `sleep_repay_cap_minutes` | `60` | The most one night can repay. |
| `page_size` | `1000` | How many samples or changes one page holds unless the caller says. |

## The shape of the data

- **Kinds.** `health::kinds::list` names them: steps, distance, floors, active and basal and total energy, active minutes, heart rate, resting and walking heart rate, HRV as RMSSD and as SDNN kept apart, SpO₂, respiratory rate, body and skin temperature and its nightly deviation, weight, height, body fat, fat, lean, muscle, bone and water mass, blood pressure, blood glucose, VO₂ max, mindful minutes, tooth brushing, wear time. Each has one unit; a source may hand a value in any unit its kind lists (lb, km, mi, kJ, °F, a ratio for a percentage), and it is converted once, here.
- **Samples** are a value over an interval or at a moment. **Daily records** are a source's own count of a day; for that source and day they win over adding up its samples.
- **Sleep** is a session with spans of stages (awake, light, deep, REM, asleep where the source does not tell stages apart, in bed, out of bed) or the source's own seconds per stage, its score, and its own numbers in `details`. Each night says when sleep began and ended and how often it broke, where the source gives spans.
- **Workouts** carry an activity in lowercase words, distance in metres, energy in kcal, steps and heart rate.
- **Sources** are a provider, an account there, and a device or app inside it. Two devices are different sources, so a day never adds two devices' steps together.
- **Days.** Each record keeps the instant in UTC and the offset where it was made, from the source's offset or IANA zone, else the `time_zone` setting. Its day follows from both. Sleep belongs to the day it ended on.
- **Reads are bounded.** `health::samples::list` and `health::changes::list` page; `health::daily::list`, `health::sleep::list` and `health::workouts::list` read at most 400 days at a time.
- **Changes.** Every write gives the rows it changed a number from one counter. `health::changes::list` with the last cursor lists exactly what changed since, and handing the same records in again changes nothing. A record the source deleted keeps its key, day and kind so a consumer knows which day to read again; its value, times and stages are blanked.

## Derived sleep readings

`health::sleep::stats` gives, for windows of days ending on a date (14 and 90 unless asked), readings derived from each day's chosen nights, so every consumer reads the same numbers against the same sleep need:

- **Debt**, night by night, oldest first: a shortfall against `sleep_need_minutes` adds; a surplus repays at `sleep_repay_ratio`, at most `sleep_repay_cap_minutes` a night; it never goes below zero.
- **Regularity**, 0 to 100: the median absolute deviation of bedtime and of wake time, averaged; 100 minus two thirds of it, so 30 minutes of spread is 80 and 120 is 20.
- **Averages**: minutes asleep and in bed, bedtime and wake time (averaged across midnight), and the sources' own score.

A day without a night recorded is counted in `days` but not in `nights`, and adds nothing to the debt.

## No data is not zero

Nothing is filled in. A day no source covered has no entry in `health::daily::list`; a night without a record is absent from `health::sleep::list`. `wear_time` tells a still day (steps 0, worn) from a day the device was not worn, where a source reports it.

## Forgetting

`health::sources::forget` deletes everything one provider (or one account of it) handed in: its records with their values, times and stages, its sources with their device names, and how far it was pulled. `health::everything::forget` (with `confirm: "forget everything"`) does the same for every provider. Nothing of a forgotten record stays in the store. What stays is one line per forgotten source: its id and the first and last day it had, which `health::changes::list` reports as a `forgotten` change so a consumer reads those days again. A source still running hands its records in again at its next sync: stop it first to keep nothing.

## A source

A source is a worker that serves `pullContract("<provider>")` from `health/backend`: given the cursor it returned last time, it answers records in the shapes above for one account, a new cursor, and whether there is more. The provider is the first part of the id, so it is the worker that registered it; no setting names a provider. A source with no deletion feed re-reads recent days and names them in `complete`: whatever the store kept from that source for those days and did not get again is deleted. Failures are `PullRefused`, with a sign-in link when a person has to act; Google Health's fixed setup page is also returned as `set_up_url`. `health::sync` reports them per source and goes on with the rest. A function of the source's own that the service cannot do at all fails with `NotPossible`, saying why and where it can be done instead.

`health/testing` has `drainPull(provider)` for a source's own tests: it follows the source's cursor to the end on a test worker and returns every answer, every record, every window declared whole, and the records the layer would refuse, with why.

A source that pushes, such as a phone app, calls `health::ingest` with the same shapes. The provider is the calling worker as the engine names it, so a worker cannot hand records in, or declare days whole, under another's name; a call from no worker is refused. It is a plain function with a JSON Schema, so a client in any language that registers as a worker calls it; records are matched by `key` per provider and account, so a client that sends a record twice, or retries a batch whose answer it lost, changes nothing.

### What a phone client hands in

The on-device stores (Health Connect on Android) have no server API: only an app on the phone reads them. A client that does:

- registers as a worker named for its source, such as `health-connect`, calls `health::ingest` with at most 5000 records per call, and sets `III_DISABLE_TRACE_PAYLOADS=1` in its own SDK;
- uses each record's Health Connect id as `key`, its `dataOrigin` package as `origin.app` and its device model as `origin.device`, so records written by different apps and devices stay separate sources;
- sends deletions it learns from the Changes API as `{ type: "deleted", of, key }`;
- maps record types to kinds: `StepsRecord` steps, `DistanceRecord` distance, `FloorsClimbedRecord` floors, `ActiveCaloriesBurnedRecord` active_energy, `TotalCaloriesBurnedRecord` total_energy, `BasalMetabolicRateRecord` basal_energy, `HeartRateRecord` (each sample) heart_rate, `RestingHeartRateRecord` resting_heart_rate, `HeartRateVariabilityRmssdRecord` hrv_rmssd, `OxygenSaturationRecord` spo2, `RespiratoryRateRecord` respiratory_rate, `WeightRecord` weight, `HeightRecord` height, `BodyFatRecord` body_fat, `LeanBodyMassRecord` lean_mass, `BoneMassRecord` bone_mass, `BodyWaterMassRecord` body_water, `BloodPressureRecord` both blood_pressure kinds, `BloodGlucoseRecord` blood_glucose, `BodyTemperatureRecord` body_temperature, `SkinTemperatureRecord` skin_temperature_deviation, `Vo2MaxRecord` vo2_max, `MindfulnessSessionRecord` mindful_minutes, `SleepSessionRecord` a sleep record with its stages, `ExerciseSessionRecord` a workout;
- hands in a tooth-brushing session as a `tooth_brushing` sample: start and end, the value in seconds, and the brush's own numbers (coverage, pressure, score) in `details`.

## Observing changes

`health::on-changed` is a signal of the moment: after a write that changed something, health raises it at most once, through the engine, with the provider, the kinds, the first and last day and the cursors before and after. It may be lost (an observer away, the engine busy), and a raise that fails is logged with its code without undoing the write. `health::changes::list` from `after` is the record: observe the event to react promptly, and read the changes to be sure of everything. It never carries a value.

## Failures

- `health::sync`, `health::sources::forget` and `health::everything::forget` refuse a call with a field they do not take, name the field and change nothing. `health::ingest` does not: a client is released apart from this worker, and a newer one may send more.
- `StoreUnavailable`: the database worker did not answer or refused, with its reason. Nothing was half written: a batch is one transaction.
- `RecordsRefused`: the request itself was wrong (`from` after `to`, more than 400 days, a page token that is not one, an ingest from no worker). A record that cannot be kept (a unit its kind does not take, an end before its start, an unknown time zone) is not a failure: it is listed in the answer's `refused` with its place in the batch.
- A source that fails in `health::sync` is `status: "failed"` with its `reason`, and its `sign_in_url` when a person has to sign in. Google Health also returns its fixed setup page as `set_up_url`.

## Permissions

Reads are open to agents, and so is `health::sync`: it pulls the person's own sources into their own store, as the schedule does, also when `sync_every_minutes` is 0 and the schedule is off. `health::ingest` is for the worker of a source that pushes: agent-guard denies it to agents by default. `health::sources::forget` and `health::everything::forget` delete the person's record and need approval. Anything that can reach the engine can call iii's `database` functions on the `health` connection directly; deny `database::*` to agents and keep the engine where only trusted workers reach it.

## Observability

Each invocation is one wide event with what it did: counts, kinds, providers, statuses. No value, time of a measurement, device or account name is put on one, and the worker keeps its inputs and outputs out of traces.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | Every function's contract and the record shapes (`health/contracts`) |
| `src/backend.ts`, `src/testing.ts` | What a source imports (`health/backend`), and `drainPull` for its tests (`health/testing`) |
| `src/kinds.ts` | The kinds, their units and conversions |
| `src/rows.ts` | Records to rows: units, offsets, days, refusals |
| `src/store.ts` | The SQLite schema, writes with change numbers, deletion and forgetting, the reads |
| `src/write.ts` | One batch kept and announced |
| `src/functions.ts`, `src/read.ts` | The reads, ingest and forget, and what the reads share |
| `src/sleep.ts` | Nights, each day's chosen by priority, and the derived sleep readings |
| `src/sync.ts`, `src/events.ts` | Finding the sources and pulling them on a schedule, the change event |
| `src/private-traces.ts` | The start check that the database worker keeps values out of traces |
| `tests/` | The layer on a test worker with the database worker played by `node:sqlite` |
