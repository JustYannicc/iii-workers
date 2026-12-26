# apple-health

Imports an Apple Health export (`export.zip` from the iPhone Health app, or the `export.xml` inside it) into the [`health`](https://github.com/JustYannicc/iii-workers/tree/main/workers/health) layer in one pass, so a person's whole Apple Health history sits beside their other sources, and reads from the export what the layer has no kind for. Apple has no API a server can read, so this is an import, not a sync: the export is read from iii's `storage` worker in ranges, streamed, and handed to `health::ingest` in batches, where it is kept as provider `apple-health`. An import runs in the background and can be cancelled; its progress says what came over, per kind and for which days, and what it read and left, per element. Records keep stable keys, so importing a newer export adds what is new; it never deletes (see [Importing again](#importing-again)). Everything else the export holds (ECGs, audiograms, vision prescriptions, Me, HRV beat-to-beat lists, workout events, metadata, records of other types) is read from the export where it is, since the export is the only way it leaves the phone (see [What is imported and what is not](#what-is-imported-and-what-is-not)).

## Install

```sh
iii call compose::add worker=health
iii call compose::add worker=storage
iii call compose::add worker=apple-health
```

`health` keeps the records and needs its own setup (its [README](https://github.com/JustYannicc/iii-workers/tree/main/workers/health)). `storage` holds the export: the worker reads it only through `storage::headObject` and `storage::getObject`, never from its own machine's disk and never by URL. An import's status and totals are kept in iii's `state` worker, scope `apple-health` (see [What state holds](#what-state-holds)).

## Quickstart

With the export in a bucket (see [Getting the export](#getting-the-export)):

```sh
iii call apple-health::import bucket=imports key=export.zip
# { "import": "4f1c…", "key": "export.zip", "key_hash": "Qm3…", "status": "running" }

iii call apple-health::imports::get import=4f1c…
# { "status": "running", "bytes_read": 1048576000, "bytes_total": 3221225472, "xml_bytes": 14680064000, "records_seen": 1874210, "records_sent": 1702000, "changed": 1702000, "by_kind": { "steps": { "count": 412093, "first": "2016-09-14", "last": "2026-12-01" }, "sleep": { … } }, "skipped_by_type": { "HKQuantityTypeIdentifierDietaryWater": 812 }, "ignored_by_element": { "Correlation": 2210, "Audiogram": 3, "Workout/WorkoutEvent": 9120, … }, … }

iii call apple-health::characteristics::get bucket=imports key=export.zip
# { "found": true, "date_of_birth": "…", "biological_sex": "…", "blood_type": "…", "skin_type": "…", "attributes": { … } }
```

## Configuration

Entry `default-apple-health` in the default Compose namespace (`apple-health` when started directly). Change it with `configuration::set`; an import reads the settings when it starts, a read of the export when it starts.

| Setting | Default | What it does |
| --- | --- | --- |
| `batch_size` | `2000` | Records handed to `health::ingest` per call at most, 2 to 5000; no more than this ever wait to be handed in |
| `max_records` | `20000000` | The most top-level records (`Record`, `Workout`, `ActivitySummary`) an import reads before it fails with `too_many_records` (see [Limits](#limits)) |
| `max_xml_mib` | `10240` | The most XML an import reads, in MiB, before it fails with `inflated_too_large` (see [Limits](#limits)) |
| `read_max_mib` | `2048` | The most XML one read of `export.xml` reads, in MiB, before it fails with `ExportUnreadable`; audiograms and vision prescriptions are near the export's end, so reading them from a larger export needs this raised |
| `read_seconds` | `900` | The longest one read of `export.xml` (Me, audiograms, vision prescriptions, HRV beats, workout events, metadata, other records) takes before it stops and fails with `ExportUnreadable`; every page is read from the export's start |
| `skip_types` | `[]` | Apple types not to import, such as `HKQuantityTypeIdentifierHeartRate`; counted in `skipped_by_type` |
| `sleep_gap_minutes` | `120` | Sleep spans of one source closer than this are one night, 1 to 1440 |
| `time_zone` | `""` | The person's usual IANA zone, such as `America/Chicago`, for records without their own `HKTimeZone`; empty uses the offset written in the export (see [Time zones](#time-zones)) |

```json
{ "id": "default-apple-health", "value": { "time_zone": "America/Chicago" } }
```

Importing and cancelling refuse a call with a field they do not take, name the field and change nothing.

## Getting the export

1. On the iPhone, open the Health app, tap the profile picture, then **Export All Health Data**, and share the `export.zip` it makes. It must be the iPhone that holds the history, or one restored from an iCloud backup with Health turned on in iCloud; a new phone that was not restored has only what it recorded itself.
2. Put the zip into a storage bucket. From a computer, ask `storage` for an upload address and send the file to it:

   ```sh
   iii call storage::presignUrl bucket=imports key=export.zip method=PUT expires_in_seconds=3600
   curl --upload-file export.zip "<url from the answer>"
   ```

   The worker reads only what is in storage, and nothing on the phone uploads to it: the zip goes in from a computer.

Either `export.zip` or the `export.xml` inside it can be imported or read, except ECGs, which only the zip holds. The XML's name is localised in some languages; the reader finds it by its `HealthData` root.

## Size

A long history makes an `export.zip` of up to about 4 GB, holding an `export.xml` of 2 GB or more with over 4 million records. It is never held whole: the zip is unpacked as it streams (only the export's XML is inflated; routes, ECGs and the clinical document pass by), and the XML is parsed as it streams, a piece at a time, with the records each piece gives handed on before the next. While an import runs, the worker holds:

- one range of the object, 2 MiB, as `storage::getObject` returns it (base64 inside an engine message, so about 2.7 MiB on the wire);
- what one 16 KiB piece of the zip inflates to, queued as text until it is parsed: at most about 16.5 MiB for a zip built to inflate as far as deflate goes, and usually under 200 KiB;
- the top-level element being parsed, at most 16 elements deep and 64 attributes of 4096 characters wide, with its `HKTimeZone` and the statistics of at most 256 types for a workout (four attributes of each);
- at most `batch_size` records waiting for `health::ingest`: the parser is handed a piece that can give no more than the batch has room for, and a full batch is handed in (the stream waits for its answer) before it reads on;
- counts per kind, per skipped type and per element left, and small caches: up to 10,000 sources, and a time zone offset per zone and day. A name, unit or zone kept past its element is copied out of the XML it was read from, so it never keeps that XML alive;
- every sleep span, to the end, from at most 1,000 sources. One night's spans can be anywhere in the file, so they are grouped into nights only after the last byte. They are held in typed arrays, sorted in place and handed on night by night: at the cap of 1,000,000 spans that measured 21 MiB held and 24 MiB at the peak (`tests/memory.test.ts`). A Watch that records stages writes a few dozen spans a night, about 15,000 a year, so a decade of two sources that record stages is about 300,000.

Measured on a zip of 850 KiB holding 1,000,000 step records (155 MiB of XML), with a `health::ingest` that keeps nothing: at most 1,999 records waited at once, and memory in use after a collection, sampled every ten batches, rose by 5 MiB. A zip of 9 KiB holding 3 million nested elements fails with `too_deep` after reading 8.6 MiB of XML, its memory up by 27 MiB. `tests/hostile.test.ts` builds the small files that grew memory with their size before these caps (a 64 MiB processing instruction's target, sources with names of 1 MiB, ten thousand sources with names of 4 KiB, a workout of 200,000 statistics, sleep from 30,000 sources, 50,000 empty XML files, an audiogram of 64 million characters) and measures the heap each holds: none more than 16 MiB, the most of it what one piece of the zip inflates to.

Progress is stored after a batch at most every five seconds, so a restart loses little but the import itself (see failures below).

## Limits

A file in a bucket is whatever someone put there, so an import, or a read of the export, stops, an import with `status: "failed"` and a `failure` code and a read with `ExportUnreadable`, before a hostile or broken file costs unbounded time or memory:

| Cap | Default | `failure` | Why |
| --- | --- | --- | --- |
| XML an import reads, inflated from the zip or not | 10 GiB (`max_xml_mib`, a setting) | `inflated_too_large` | A zip bomb: deflate inflates up to about 1000 times, so a 4 GB zip could ask for terabytes. The largest exports people report hold a few GB of XML for a decade of Watch data; 10 GiB leaves twice that, and a person with more can raise it. |
| XML one read of `export.xml` reads | 2 GiB (`read_max_mib`, a setting) | (a read's `ExportUnreadable`) | Every page is a pass from the export's start, and every other read waits for it. |
| Top-level records | 20 million (`max_records`, a setting) | `too_many_records` | Real exports hold 4 to 10 million; it bounds an import's time on a file of small records that inflates far. |
| One text node, comment, CDATA section, processing instruction or the DOCTYPE | 1 MiB of characters | `text_too_large` | Apple writes only whitespace between elements. |
| One attribute value, tag name, attribute name or processing instruction's target | 4096 characters | `attribute_too_large` | Apple's longest values, device descriptions, are a few hundred characters. |
| Attributes on one element | 64 | `too_many_attributes` | Apple's widest, a vision prescription's eye or an audiogram's point, has about twenty. Checked while the tag is still being read, so a tag of a million attributes stops within its first pieces. |
| How deep elements nest | 16 | `too_deep` | Apple's nest four (`HealthData`, `Workout`, `WorkoutActivity`, `WorkoutEvent`). The parser keeps every open element, so nesting is what a small zip could otherwise grow without end. |
| An `<!ENTITY` in the DOCTYPE, outside its comments | none allowed | `entity_declared` | Apple's DTD declares no entity. Entities are never expanded in any case: the parser knows only XML's five and character references, and counts any other in `xml_errors`. Failing on a declaration says plainly that the file is not an export as the Health app writes it. |
| XML files in the zip that may be the export | 16 | `too_many_xml_files` | Apple's zip has one, `export.xml` (its clinical document, `export_cda.xml`, is not one). The first whose root is `HealthData` is the export; no XML file after it is read. |
| Sleep spans held to the end | 1 million, from at most 1,000 sources | `sleep_too_large` | They are grouped into nights only after the last byte; a decade of nightly stages from two sources is a third of the cap, and a person has a handful of sources. `skip_types` can leave sleep out. |
| Spans in one night of one source | 5,000 | none: the night is skipped | A real night has a few dozen. The night is counted in `sleep_nights_skipped` and its spans in `skipped_by_type`; the rest of the import goes on. |
| `WorkoutStatistics` types in one workout | 256 | none: the rest are left | Apple writes about a dozen. Each one past them is counted in `ignored_by_element` as `Workout/WorkoutStatistics`. |
| Elements kept inside one element a read returns | 10,000 | (a read's `ExportUnreadable`) | An HRV list, the largest, has a few hundred beats. |
| Characters on one page a read returns | about 4 million | none: the page ends early, with `next_offset`; one element larger than that alone fails with `ExportUnreadable` | Apple's largest elements, an HRV reading with its beats or a workout with its laps, hold tens of thousands. |
| A zip's directory, for the ECG reads | 8 MiB, about 80,000 files | (a read's `ExportUnreadable`) | An export's, with a decade of routes and ECGs, has a few thousand files. |

The caps other than `max_xml_mib`, `read_max_mib` and `max_records` are constants in `src/limits.ts` and `src/zip-index.ts`: no export comes near them. Other files in the zip (routes, ECGs, clinical documents) are never inflated by an import, so they count toward nothing but `bytes_read`.

## What is imported and what is not

Every part of an export is in one of three places, and each names its function. Imported parts reach the layer through `apple-health::import`, which hands them to `health::ingest`; read them back with the function named. What the layer has no kind for is read from the export where it is: the export is the only way it leaves the phone. Where another route reaches a part whole, a function refuses with `NotOffered` (provider `apple-health`) naming that route. Nothing an import leaves fails it, and `ignored_by_element` counts what it read and left, by element.

| Imported, or read from the export (12) | Needs another route (3) | Not possible (0) |
| --- | --- | --- |
| `Record` of a mapped type: steps, distance, floors, active and basal energy, exercise minutes, heart rate, resting and walking heart rate, HRV (SDNN), SpO2, respiratory rate, VO2 max, weight, height, body fat, lean mass, body temperature, wrist temperature, blood pressure, blood glucose, mindful minutes. One `sample` each, in Apple's unit where the layer takes it (a fraction becomes `ratio`): imported, `health::samples::list` | **Workout routes** (`workout-routes/*.gpx`): location tracks, not measurements of the body; the GPX files stay in the zip in storage, for a tool that reads GPX: `apple-health::workout-routes::list` | None: every part of an export is either imported, read from it, or reached by another route. |
| `Record` of sleep analysis. One `sleep` record per night and source, its stages in order (in bed, awake, core as light, deep, REM, asleep): imported, `health::sleep::list` | **Clinical records** (`ClinicalRecord`, `clinical-records/*.json`, `export_cda.xml`): copies of a provider's own FHIR and CDA documents, which its patient portal holds whole: `apple-health::clinical-records::list` |  |
| `Workout`, in the form before iOS 16 (totals on the element) and after (`WorkoutStatistics`). Activity, distance, energy, average and maximum heart rate, steps: imported, `health::workouts::list` | **Records inside a `Correlation` or a `Workout`**: they repeat top-level records, which are imported, so `health::samples::list` over its start and end reaches them: `apple-health::nested-records::list` |  |
| `ActivitySummary`. `daily` records of the day's move energy and exercise minutes, from app `Activity`: imported, `health::daily::list` |  |  |
| **ECGs** (`electrocardiograms/*.csv`): a waveform; read from the zip's directory and the one file, by ranged reads, however large the export: `apple-health::ecgs::list`, `apple-health::ecgs::get` |  |  |
| **Audiograms** (`Audiogram`): each test with its points (`SensitivityPoint`: frequency, each ear's threshold, unit and masking): `apple-health::audiograms::list` |  |  |
| **Vision prescriptions** (`VisionPrescription`): each with its eyes (`RightEye`, `LeftEye`: sphere, cylinder, axis, add, …), attachments and metadata: `apple-health::vision-prescriptions::list` |  |  |
| **Me** (date of birth, biological sex, blood type, skin type, and every other attribute of `Me`): `apple-health::characteristics::get` |  |  |
| **HRV beat-to-beat lists** (`HeartRateVariabilityMetadataList` inside an HRV `Record`): every beat's bpm and time, with the record that places it; the layer keeps the SDNN: `apple-health::hrv-beats::list` |  |  |
| **Workout events and activities** (`WorkoutEvent`, `WorkoutActivity` inside a `Workout`): pauses, resumes, laps, segments, markers, and the legs of a multisport workout with their own events, statistics and metadata: `apple-health::workout-events::list` |  |  |
| **Metadata** (`MetadataEntry` on a `Record`, `Workout` or `Correlation`, the `HKTimeZone` an import uses among them): motion context, entered by hand, indoor or outdoor, weather, METs, a food's name on a food correlation, and the rest: `apple-health::metadata::list` |  |  |
| **`Record` of any other type** (nutrition, hearing exposure, cycle tracking, symptoms, stand hours, walking metrics, …): the layer has no kind for them (`health::kinds::list` names those it has); counted in `skipped_by_type` by an import, as are a unit the layer does not take and the `skip_types` setting: `apple-health::other-records::list` |  |  |

An ECG's CSV starts with the person's name and date of birth: `apple-health::ecgs::get` never returns them, and returns the other header fields (recorded, classification, symptoms, device, sample rate, lead, unit) when Apple wrote them in English; the voltages are always there. The ECG app writes one file per recording, so listing needs no more than the zip's directory.

The reads of `export.xml` (every function above from audiograms down) stream the XML from its start through the same reader and caps an import uses, and stop once their page is full. **Every page costs a pass over the export from its start to that page**: a deflated zip cannot be entered in the middle, so `offset` counts elements passed over, not a place in the file, and the next page reads again what the one before read. `Me` is near the start, so `apple-health::characteristics::get` reads only the first range; audiograms and vision prescriptions are near the end, so each page of them goes through the whole file, which on a large export takes as long as an import takes to read it (minutes for a few GB). Each read is bounded on the worker: by `read_max_mib` (2 GiB unless set) in XML read, and by `read_seconds` (15 minutes unless set) in time, after which it stops and fails with `ExportUnreadable` saying so, whatever the caller waits. `from` and `to` narrow what a page holds, not what is read to reach it. Memory is what an import holds for the XML, plus the page asked for: 50 elements unless `limit` says otherwise, 200 at most, and never more than about 4 million characters of attributes, past which the page ends early with `next_offset`; an element passed over to reach the page is counted, not kept. Each answers Apple's attributes as written, so nothing is lost in translation; `offset` and the answer's `next_offset` page through, and `from` and `to` (instants) narrow by start. One read of the export runs at a time per worker, the ECG reads included; others wait their turn.

Each record's origin is the source app as Apple names it and the device by its `name:` (`Apple Watch`, `iPhone`), so a Watch and an iPhone stay two sources and the layer never adds their steps together.

## Time zones

Apple writes every date in the export with one offset: the phone's at export time, not where the record was made. A run in Sydney exported in Chicago reads as Chicago time. The instant is right; the day it belongs to may not be. So each record's zone is, in order:

1. its own `HKTimeZone` metadata, which Apple adds to some records, workouts among them, when it names a zone `Intl` knows;
2. the `time_zone` setting, the person's usual zone, with its summer time;
3. the offset written in the export.

The record carries the zone (`time_zone`) or the offset (`offset`) it was placed in, and `by_kind` counts days in it. A night belongs to the day it ends. Keys do not depend on the zone, so importing again with a different `time_zone` updates the same records.

## Importing again

Importing the same export twice changes nothing, and a newer export adds what it has that the last one did not. Importing never deletes, so a newer export does not make the layer match Apple Health:

- A record deleted in Apple Health stays in the layer.
- A record edited in Apple Health stays beside its edited copy: a sample's key holds its value, and a workout's its start and end.
- A sample's key is its type, source, device (Apple's device string without the object address it starts with, which differs between exports), start, end, value and unit. Two samples alike in all of these are one record, and the layer keeps the last.
- A night's key holds the start of its first span, and which spans make one night depends on `sleep_gap_minutes`. After the gap changes, or a night gains an earlier span, the old night stays beside the new one.

A failed or cancelled import is never resumed: importing the export again starts at its beginning and hands in the same keys, so nothing is counted twice. To start clean, forget everything this worker handed in, then import the newest export again:

```sh
iii call health::sources::forget provider=apple-health
iii call apple-health::import bucket=imports key=export.zip
```

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `apple-health::import` | Starts importing an export from `bucket` and `key` in `storage`; returns the import's id, the key and its hash straight away | `ImportRunning`, `ImportRefused`, `CallFailed` |
| `apple-health::imports::get` | An import's progress: status, bytes read, XML read, records seen, sent, changed and refused, sleep sessions and nights skipped, workouts, elements left by name, and `failure` with `reason` when it failed; while the worker that ran it runs, also per kind the count with first and last day, skipped by type, and the layer's first refusals | `NoSuchImport`, `CallFailed` |
| `apple-health::imports::list` | Every import, newest first, with its progress | `CallFailed` |
| `apple-health::imports::cancel` | Stops a running import and marks it cancelled; what was handed in stays | `NoSuchImport`, `ImportNotRunning`, `CallFailed` |
| `apple-health::ecgs::list` | The ECGs in an export.zip: each one's name, day and size, by name, a page at a time (`limit`, 100 unless given, 1000 at most; `offset`) | `ExportUnreadable` |
| `apple-health::ecgs::get` | One ECG by name: recorded, classification, symptoms, device, sample rate, lead, unit, and every voltage | `ExportUnreadable`, `NoSuchEcg` |
| `apple-health::characteristics::get` | Me: date of birth, biological sex, blood type, skin type, and every attribute | `ExportUnreadable` |
| `apple-health::audiograms::list` | Hearing tests with their points, a page at a time | `ExportUnreadable` |
| `apple-health::vision-prescriptions::list` | Glasses and contact lens prescriptions with their eyes, a page at a time | `ExportUnreadable` |
| `apple-health::hrv-beats::list` | HRV readings with every beat, by window, a page at a time | `ExportUnreadable` |
| `apple-health::workout-events::list` | Each workout's events and activities, by window, a page at a time | `ExportUnreadable` |
| `apple-health::metadata::list` | Metadata on records, workouts and correlations, by type and window, a page at a time | `ExportUnreadable` |
| `apple-health::other-records::list` | Records of types the layer has no kind for, or of one `type`, by window, a page at a time | `ExportUnreadable` |
| `apple-health::workout-routes::list` | Always refuses: the GPX files stay in the zip in storage | `NotOffered` |
| `apple-health::clinical-records::list` | Always refuses: the provider's patient portal holds them | `NotOffered` |
| `apple-health::nested-records::list` | Always refuses: `health::samples::list` reaches them | `NotOffered` |

- `ImportRunning`: one import runs at a time; it names the running one. Follow it with `apple-health::imports::get`, or stop it with `apple-health::imports::cancel`.
- `ImportRefused`: no object at that bucket and key, no such bucket, a key storage refuses, the storage worker not on the engine, or the `time_zone` setting is not an IANA zone. The reason says which, never the bucket or key.
- `CallFailed`: the state worker failed or is not running.
- `NoSuchImport`: no import with that id; `apple-health::imports::list` names them.
- `ImportNotRunning`: the import asked to stop has ended, or ran in a process before this one; it names its status.
- `ExportUnreadable`: the object could not be opened (as for `ImportRefused`) or read, is not a zip (for ECGs), is not an Apple Health export, is cut short, or hit a [limit](#limits). The reason says which, never the bucket or key.
- `NoSuchEcg`: the export has no ECG by that name; `apple-health::ecgs::list` names them.
- `NotOffered`: names the route that reaches it after `It needs`.

An import that started can still end as `status: "failed"`, with a `failure` code and a `reason`: `not_an_export`; `cut_short` (its XML ends before its root closes, or the zip stops in a file after it, as after an upload or a copy that stopped); `unreadable` (a broken zip); `read_failed` (`storage::getObject` failed four times running, or the object changed while it was read); `health_unavailable` (the health worker did not take a batch after five attempts); `interrupted` (the worker stopped while it ran); or one of the [limits](#limits). It ends `status: "cancelled"`, with no `failure`, when `apple-health::imports::cancel` stopped it. Importing the same export again is always safe. Records the health layer refuses are counted in `refused`, with the first few reasons in `refusals`; they do not stop the import.

One import runs at a time, held in the worker's memory, which holds because iii runs one process per worker name and refuses a second (`WORKER_NAMESPACE_CONFLICT`, see [Effect on iii](https://github.com/JustYannicc/iii-workers/blob/main/docs/effect-on-iii.md)).

## What state holds

The stock `state` worker's SDK copies each call's input and output into the engine's traces unless its own process sets `III_DISABLE_TRACE_PAYLOADS=1`, so whatever this worker writes to state can land in traces. It writes only what is not health data: per import its id, a hash of its bucket and key (never the key), its status, when it started and ended (the worker's clock), its byte and record totals (bytes read and total, XML read, XML errors, records seen, sent, changed and refused, batches, sleep sessions, sleep nights skipped, workouts), the elements it left by name (`ignored_by_element`: Apple's element names, such as `Audiogram` or `Workout/WorkoutEvent`, which say what an export holds rather than what a person tracks), and its `failure` code. Not the export's date, no day, no count per kind or per Apple type (which say what a person tracks), and no refusal from the layer (which may quote a record). The reads of the export write nothing to state.

Those stay in the memory of the worker that ran the import, and `apple-health::imports::get` answers them while it runs. After a restart an import reads from state: `by_kind`, `skipped_by_type`, `refusals` and `exported` are absent, and `reason` is the sentence for its `failure` code, or for a cancel.

## Permissions

`apple-health::imports::get` and `apple-health::imports::list` only read progress, and the reads of the export (`ecgs`, `characteristics::get`, `audiograms`, `vision-prescriptions`, `hrv-beats`, `workout-events`, `metadata`, `other-records`) only read it, so agents may call them without approval, as they may call the health layer's own reads: they answer with a person's heart recordings, hearing, eyesight, and Me (date of birth, sex, blood type, skin type), as `health::samples::list` answers with their heart rate. So `apple-health::characteristics::get` answers an agent with the person's date of birth, biological sex and blood type without asking anyone. A deployment that wants an agent to ask before reading Me, or any of these, takes it out of its rules. The refusing functions read nothing. `apple-health::import` writes a person's history into the health layer, and `apple-health::imports::cancel` stops one; both are left out of the rules, so an agent's call waits for a person's approval. Both are marked `onBehalf: "nobody_else"`: they change only the person's own record and this worker's own, cost nothing and reach nobody else. `apple-health::on-config-change` is the settings reload hook: the engine calls it, agents may not.

## Observability

This worker keeps every function's input and output out of the engine's traces: its first import, `iii-effect/private`, sets `III_DISABLE_TRACE_PAYLOADS=1` before anything is served, whatever the environment says. The export's ranges cross the engine as `storage::getObject` answers; whether the storage worker's own traces keep them is the storage worker's setting, not this one's. Each call is one wide event, with the import's id, the hash of its bucket and key, and the object's size. Each import is one more wide event (action `import`) from start to end, with totals only: bytes, XML read, records seen, sent, changed and refused, batches, how many kinds and how many records skipped, sleep nights skipped, how many elements were left and under how many names (the names are in state and the progress, never on the event), and on failure its `failure` code. A read's event carries how many it returned and whether there are more, or whether Me was found; an ECG read's, the number of ECGs or of samples. No event carries a value, a day, a kind or Apple type, a source's or device's name, a key, a path or a bucket.

## Not established

- Whether real exports carry medications (iOS 16 and later) and state of mind (iOS 17 and later), and as which elements. If they come as `Record`s of their own types, an import counts them in `skipped_by_type` and `apple-health::other-records::list` reads them; if as elements of their own, `ignored_by_element` names them on the first real import, which says what reads them.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | The import's contracts, the cancel and the progress; it re-exports the rest and the failures |
| `src/contracts/ecgs.ts`, `src/contracts/reads.ts`, `src/contracts/refused.ts`, `src/contracts/object.ts` | The ECG reads, the reads of export.xml, the refusing functions, and the export they take |
| `src/failures/` | One file per way something fails: the functions' tagged failures, the run's, and the reader's |
| `src/imports.ts` | Imports as a service: one at a time, in the background, cancellable, status and totals in `state` |
| `src/stored.ts` | What `state` holds of an import, and the reason for each failure code |
| `src/run.ts` | One import: the export stepped through, batches handed to `health::ingest` |
| `src/source.ts` | Where the bytes come from: `storage::headObject`, then `storage::getObject` in ranges |
| `src/zip-index.ts`, `src/ecg.ts` | The zip's directory, zip64 included, read by ranges; one file out of it; an ECG's CSV |
| `src/reader.ts`, `src/selective.ts` | The zip, streamed a step at a time, with only the export's XML inflated |
| `src/document.ts`, `src/saxes-buffers.ts` | The XML, queued and parsed a piece at a time, with the caps checked as it goes, the parser's own buffers among them |
| `src/detached.ts` | Copies a string kept past its element out of the XML it was read from |
| `src/elements.ts` | What an import does with each element, and what it counts as left |
| `src/scan.ts`, `src/collect.ts`, `src/reads.ts` | The reads of export.xml: one at a time, the elements they collect, their answers |
| `src/limits.ts` | The caps and the failures they give |
| `src/records.ts`, `src/sleep.ts`, `src/apple.ts`, `src/zones.ts` | Apple's elements, types, units, dates and devices in the layer's shapes; sleep held and grouped night by night; time zones and days |
| `src/tally.ts` | The counts the progress reports |
| `src/settings.ts` | What a person tunes |
| `tests/` | Imports of a made-up export with the traps of real ones, files that hit each cap, small hostile files with the heap each holds, the peaks measured, what state holds, cancelling, the reads of the export, ECGs in plain and zip64 zips, and the refusals, against stand-ins for `health` and `storage` |
