# apple-health

Imports an Apple Health export (`export.zip` from the iPhone Health app, or the `export.xml` inside it) into the [`health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/health) layer, once, so a person's whole Apple Health history sits beside their other sources. Apple has no API a server can read, so this is an import, not a sync: the export is read from iii's `storage` worker or from a path on the worker's machine, streamed, and handed to `health::ingest` in batches. An import runs in the background; its progress says what came over, per kind, and for which days. Records keep stable keys, so importing a newer export later adds what is new; it never deletes (see [Importing again](#importing-again)).

## Install

```sh
iii call compose::add worker=health
iii call compose::add worker=storage
iii call compose::add worker=apple-health
```

`health` keeps the records and needs its own setup (its [README](https://github.com/JustYannicc/iii-workers/tree/main/workers/health)). `storage` is only needed to import from a bucket; a path on the worker's machine works without it. Progress is kept in iii's `state` worker, scope `apple-health`.

## Quickstart

With the export in a bucket (see [Getting the export](#getting-the-export)):

```sh
iii call apple-health::import object='{"bucket":"imports","key":"export.zip"}'
# { "import": "4f1c…", "status": "running" }

iii call apple-health::imports::get import=4f1c…
# { "status": "running", "bytes_read": 1048576000, "bytes_total": 3221225472, "records_seen": 1874210, "records_sent": 1702000, "changed": 1702000, "by_kind": { "steps": { "count": 412093, "first": "2016-09-14", "last": "2026-12-01" }, "sleep": { … } }, "skipped_by_type": { "HKQuantityTypeIdentifierDietaryWater": 812 }, … }

iii call apple-health::import path=/srv/imports/export.zip
```

## Configuration

Entry `apple-health` in iii's configuration worker. Change it with `configuration::set`; an import reads the settings once, when it starts.

| Setting | Default | What it does |
| --- | --- | --- |
| `batch_size` | `2000` | Records handed to `health::ingest` per call, 1 to 5000 |
| `skip_types` | `[]` | Apple types not to import, such as `HKQuantityTypeIdentifierHeartRate`; counted in `skipped_by_type` |
| `sleep_gap_minutes` | `120` | Sleep spans of one source closer than this are one night, 1 to 1440 |
| `time_zone` | `""` | The person's usual IANA zone, such as `Europe/Zurich`, for records without their own `HKTimeZone`; empty uses the offset written in the export (see [Time zones](#time-zones)) |

```json
{ "id": "apple-health", "value": { "time_zone": "Europe/Zurich" } }
```

## Getting the export

1. On the iPhone, open the Health app, tap the profile picture, then **Export All Health Data**, and share the `export.zip` it makes. It must be the iPhone that holds the history, or one restored from an iCloud backup with Health turned on in iCloud; a new phone that was not restored has only what it recorded itself.
2. Put the zip into a storage bucket. From a computer, ask `storage` for an upload address and send the file to it:

   ```sh
   iii call storage::presignUrl bucket=imports key=export.zip method=PUT expires_in_seconds=3600
   curl --upload-file export.zip "<url from the answer>"
   ```

   There is no way yet to put it there straight from the phone. A path on the worker's machine also works: copy the zip there and pass `path`.

Either `export.zip` or the `export.xml` inside it can be imported. The XML's name is localised in some languages; the reader finds it by its `HealthData` root.

## Size

A long history makes an `export.zip` of up to about 4 GB, holding an `export.xml` of 2 GB or more with over 4 million records. It is never held whole: the zip is unpacked as it streams (only the export's XML is inflated; routes, ECGs and the clinical document pass by), and the XML is parsed as it streams. While an import runs, the worker holds:

- one chunk of the file (64 KiB from a path; whatever the HTTP stream delivers from storage);
- the top-level element being parsed, with its metadata and workout statistics;
- at most `batch_size` records waiting for `health::ingest` (the stream waits for each answer before it reads on);
- counts per kind and per skipped type, and small caches: up to 10,000 sources, and a time zone offset per zone and day;
- every sleep span, until the end. One night's spans can be anywhere in the file, so they are grouped into nights only after the last byte. This is the one part that grows with the history: a small object per stage change, so years of Watch sleep stages are a few hundred thousand of them.

Progress is stored after a batch at most every five seconds, so a restart loses little but the import itself (see failures below).

## What is imported and what is not

| Apple | Health layer |
| --- | --- |
| `Record` of a mapped type: steps, distance, floors, active and basal energy, exercise minutes, heart rate, resting and walking heart rate, HRV (SDNN), SpO2, respiratory rate, VO2 max, weight, height, body fat, lean mass, body temperature, wrist temperature, blood pressure, blood glucose, mindful minutes | One `sample` each, in Apple's unit where the layer takes it (a percentage Apple stores as a fraction becomes `ratio`) |
| `Record` of `HKCategoryTypeIdentifierSleepAnalysis` | One `sleep` record per night and source, its stages in order (in bed, awake, core as light, deep, REM, asleep) |
| `Workout` | One `workout`: activity, distance, energy, average and maximum heart rate, steps, from the workout's totals or its `WorkoutStatistics` |
| `ActivitySummary` | `daily` records for the day's move energy and exercise minutes, from app `Activity` |

Each record's origin is the source app as Apple names it and the device by its `name:` (`Apple Watch`, `iPhone`), so a Watch and an iPhone stay two sources and the layer never adds their steps together. Records nested in a `Correlation` or a `Workout` repeat top-level ones and are left out. Any other type, a unit the layer does not take, and the `skip_types` setting are counted in `skipped_by_type`, never failing the import.

Not imported, because the health layer has no shape for them:

- **Workout routes** (`workout-routes/*.gpx`): location tracks, not measurements of the body.
- **ECGs** (`electrocardiograms/*.csv`): waveforms, not a value at a moment.
- **Clinical records** (`ClinicalRecord`, `clinical-records/*.json`, `export_cda.xml`): medical documents from providers, in FHIR and CDA.
- **Audiograms** and vision prescriptions: hearing and eye tests with many values per test.
- **Me characteristics** (date of birth, sex, blood type, skin type): facts about the person, not data over time.

## Time zones

Apple writes every date in the export with one offset: the phone's at export time, not where the record was made. A run in Sydney exported in Zurich reads as Zurich time. The instant is right; the day it belongs to may not be. So each record's zone is, in order:

1. its own `HKTimeZone` metadata, which Apple adds to some records, workouts among them, when it names a zone `Intl` knows;
2. the `time_zone` setting, the person's usual zone, with its summer time;
3. the offset written in the export.

The record carries the zone (`time_zone`) or the offset (`offset`) it was placed in, and `by_kind` counts days in it. A night belongs to the day it ends. Keys do not depend on the zone, so importing again with a different `time_zone` updates the same records.

## Importing again

Importing the same export twice changes nothing, and a newer export adds what it has that the last one did not. Importing never deletes, so a newer export does not make the layer match Apple Health:

- A record deleted in Apple Health stays in the layer.
- A record edited in Apple Health stays beside its edited copy: a sample's key holds its value, and a workout's its start and end.
- A night's key holds the start of its first span, and which spans make one night depends on `sleep_gap_minutes`. After the gap changes, or a night gains an earlier span, the old night stays beside the new one.

To start clean, forget everything this worker handed in, then import the newest export again:

```sh
iii call health::sources::forget provider=apple-health
iii call apple-health::import path=/srv/imports/export.zip
```

## Did my Apple Health ever reach Google?

The Google Health iOS app copies Apple Health into Google, but only the last three months of history. To see what reached Google and what only this import has:

1. When the import is done, note `by_kind` from `apple-health::imports::get`: per kind the first and last day.
2. Call `health::coverage` with `provider=google-health`. Sources whose `app` starts with `health_kit` are the points the Google Health app copied from Apple Health (platform `HEALTH_KIT`).
3. Compare per kind: where Google's `first` is months after this import's `first`, the older history reached the layer only through this import.

`google-health::origins::list` answers the same question from Google's side, without the layer.

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `apple-health::import` | Starts importing an export from `object` (`bucket` and `key` in `storage`) or `path` (absolute, on the worker's machine); returns the import's id at once | `ImportRunning`, `ImportRefused`, `CallFailed` |
| `apple-health::imports::get` | An import's progress: status, bytes read, records seen, sent, changed and refused, per kind the count with first and last day, sleep sessions, workouts, skipped by type | `NoSuchImport`, `CallFailed` |
| `apple-health::imports::list` | Every import, newest first, with its progress | `CallFailed` |

- `ImportRunning`: one import runs at a time; it names the running one. Follow it with `apple-health::imports::get`.
- `ImportRefused`: neither or both of `object` and `path`; a relative path, or nothing at it, or not a file; the `time_zone` setting is not an IANA zone; the storage worker's signed address could not be fetched or answered with an error (404 for a missing object). The reason says which, never the path.
- `CallFailed`: `storage::presignUrl` or the state worker failed or is not running.
- `NoSuchImport`: no import with that id; `apple-health::imports::list` names them.

An import that started can still end as `status: "failed"` with a `reason`: the file is not an Apple Health export, the export is cut short (its XML ends before its root closes, or the zip stops in a file after it, as after an upload or a copy that stopped), the zip is unreadable, the file or object stopped arriving, the health worker did not take a batch after five attempts, or the worker stopped while it ran. Importing the same export again is always safe. Records the health layer refuses are counted in `refused`, with the first few reasons in `refusals`; they do not stop the import.

## Permissions

`apple-health::imports::get` and `apple-health::imports::list` only read progress, so agents may call them without approval. `apple-health::import` writes a person's history into the health layer and is left out of the rules, so an agent's call waits for a person's approval. `apple-health::on-config-change` is the settings reload hook: the engine calls it, agents may not.

## Observability

Function payloads stay out of the engine's traces (`III_DISABLE_TRACE_PAYLOADS`); the export's bytes go from storage to the worker by URL, never through a function. Each call is one wide event, with the import's id, the file's name without its folder, and where it came from. Each import is one more wide event (action `import`) from start to end, with counts only: bytes, records seen, sent, changed and refused, batches, records per kind, skipped per type, and on failure a tag or code. No event carries a value, a day, a source's or device's name, a path or a bucket.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | The functions' contracts, the progress and the failures |
| `src/imports.ts` | Imports as a service: one at a time, in the background, progress in `state` |
| `src/run.ts` | One import: the export read through, batches handed to `health::ingest` |
| `src/source.ts` | Where the bytes come from: a signed GET from `storage`, or a file |
| `src/reader.ts` | The zip and the XML, streamed |
| `src/records.ts`, `src/apple.ts` | Apple's elements, types, units, dates and devices in the layer's shapes |
| `src/tally.ts` | The counts the progress reports |
| `src/settings.ts` | What a person tunes |
| `tests/` | Imports of a made-up export with the traps of real ones, against stand-ins for `health` and `storage` |
