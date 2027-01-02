---
name: apple-health
description: >-
  Imports a person's Apple Health export (export.zip from the iPhone Health app) into the health layer in one pass, from an object in iii's storage worker, reports what came over per kind and for which days, and reads from the export what the layer has no kind for: ECGs, audiograms, vision prescriptions, Me (date of birth, sex, blood type), HRV beat-to-beat lists, workout events, metadata and records of other types. Use it when a person wants their Apple Health history in the health worker, asks how an import is going or wants it stopped, or asks for any of those; to read the imported data, use the health worker.
---

# apple-health

Apple Health has no API a server can read, so its history comes in as an export: the person makes `export.zip` on their iPhone, puts it into a `storage` bucket, and this worker reads it in ranges through `storage::getObject` and streams it into the `health` layer through `health::ingest`, as provider `apple-health`. An import runs in the background, one at a time, and can take a long while for years of data (an export of up to about 4 GB). Records keep stable keys, so importing the same export twice is safe and a newer one adds what is new. Importing never deletes: a record deleted or edited in Apple Health, or a night grouped differently after `sleep_gap_minutes` changed, stays in the layer beside the newer data. What the layer has no kind for is read from the export where it is, on each call.

## When to Use

- A person wants their Apple Health history in the health layer: `apple-health::import` with `bucket` and `key` of the export in storage, then follow it with `apple-health::imports::get`.
- A person has no export: tell them to open the Health app on the iPhone that holds their history (or one restored from iCloud with Health on), tap the profile picture, then Export All Health Data, and put the zip into a storage bucket.
- A person asks how an import is going or whether it finished: `apple-health::imports::get`; without the id, `apple-health::imports::list`, newest first. To stop it: `apple-health::imports::cancel`.
- A person asks which years came over: `by_kind` in the progress has, per kind (and `sleep`, `workout`), the count and the first and last day.
- A person asks why a type is missing: `skipped_by_type` names the Apple types that were not imported, while the worker that ran the import runs; `ignored_by_element` names the elements read and left.
- A person asks for their ECGs: `apple-health::ecgs::list` with the export's `bucket` and `key`, then `apple-health::ecgs::get` with one `ecg`. Only an `export.zip` holds them.
- A person asks for their date of birth, sex, blood type or skin type as Apple Health has them: `apple-health::characteristics::get`, which reads only the start of the export.
- A person asks for hearing tests, glasses prescriptions, the beats behind an HRV reading, a workout's laps, pauses or legs, a record's metadata, or a type the layer has no kind for (water, symptoms, cycle tracking): the matching read below, a page at a time; narrow by `from` and `to`, and `type` where it takes one.

## Boundaries

- Each call imports one export; it does not follow Apple Health afterwards. A newer export needs another import.
- It cannot fetch the export from the phone or from iCloud: a person makes it and puts it where the worker can read it.
- One import at a time: `ImportRunning` names the running one; wait for it with `apple-health::imports::get`, or ask the person before cancelling it.
- A cancelled or failed import is never resumed; importing the export again starts over and is safe.
- It reads only objects in iii's storage worker, never a file on a machine or a URL.
- `ImportRefused` says what to fix: another bucket than the one exports are read from (`files`, unless whoever runs the engine named another), no object at that bucket and key, no such bucket, or the storage worker missing from the engine; a bad `time_zone` setting is for a person to correct.
- An import that ends `failed` says why in `failure` and `reason`. Importing the same export again is safe and the usual remedy for `read_failed`, `health_unavailable` and `interrupted`; `cut_short` needs the person to make or upload the export again; `inflated_too_large` or `too_many_records` on a real export needs a person to raise `max_xml_mib` or `max_records`; `text_too_large`, `attribute_too_large`, `too_deep`, `too_many_attributes`, `too_many_xml_files` and `entity_declared` mean the file is not an export as the Health app writes it; `sleep_too_large` is lifted by skipping sleep with `skip_types`. A night with more spans than a night can hold is skipped, not fatal: `sleep_nights_skipped` counts it.
- The reads of export.xml stream it from the start on every call, each page included: audiograms and vision prescriptions sit near its end, so on a large export every page takes minutes. Ask for a `limit` big enough to need few pages, give the call a long timeout, and do not call it again while one runs. They run one at a time, and each stops after `read_seconds` (15 minutes unless set) or `read_max_mib` of XML (2 GiB unless set) with `ExportUnreadable`; on a larger export, a person raises `read_max_mib`. A page holds at most about 4 million characters and may end early: always follow `next_offset` to page.
- To make the layer match a newer export, with deletions and edits: `health::sources::forget` with provider `apple-health`, then import the newest export again. Ask the person first; it deletes everything this worker handed in.
- Routes and clinical records are not read here; their functions refuse with `NotOffered`, naming the route (`It needs …`).
- It writes nothing back to Apple Health. To undo an import, `health::sources::forget` with provider `apple-health`.
- To read imported data, use the `health` worker's functions; this worker only reports what it handed in and reads what the layer has no kind for.
- The settings (batch size, record and XML caps, a read's XML cap and time, skipped types, sleep gap, time zone) are for a person to change in iii (entry `apple-health`); do not call `apple-health::on-config-change`.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.

## Functions

- `apple-health::import` — start importing an export from `bucket` and `key` in storage; returns the import's id straight away. Waits for a person's approval when an agent calls it.
- `apple-health::imports::get` — an import's progress: status, bytes, records seen, sent and refused, elements left, and `failure` and `reason` when it failed; while its worker runs, per kind the first and last day and what was skipped by type.
- `apple-health::imports::list` — readable imports newest first, with progress. Check `unreadable_imports` for skipped records.
- `apple-health::imports::cancel` — stop a running import; `ImportNotRunning` when it already ended. Waits for a person's approval when an agent calls it.
- `apple-health::ecgs::list` — the ECGs in an export.zip, each with its name and day, a page at a time (`limit`, `offset`, `next_offset`); `ExportUnreadable` for an XML alone or a missing object.
- `apple-health::ecgs::get` — one ECG by `ecg` name: recorded, classification, symptoms, device, sample rate and up to 3600 samples per page. Pass `next_offset` as `offset` until absent, optionally lowering `limit`. `NoSuchEcg` for a name the export lacks.
- `apple-health::characteristics::get` — Me: date of birth, biological sex, blood type, skin type; `found` false when the export has none.
- `apple-health::audiograms::list` — hearing tests with each frequency's thresholds per ear.
- `apple-health::vision-prescriptions::list` — glasses and contact lens prescriptions with each eye's values.
- `apple-health::hrv-beats::list` — HRV readings with every beat's bpm and time.
- `apple-health::workout-events::list` — each workout's events (pauses, laps, segments) and activities (multisport legs).
- `apple-health::metadata::list` — metadata on records, workouts and correlations; `type` narrows to one Apple type or workout activity.
- `apple-health::other-records::list` — records of types the layer has no kind for, or of one `type`.
- `apple-health::workout-routes::list` — refuses with `NotOffered`: the GPX files stay in the zip in storage.
- `apple-health::clinical-records::list` — refuses with `NotOffered`: the provider's patient portal holds them.
- `apple-health::nested-records::list` — refuses with `NotOffered`: `health::samples::list` reaches them.
- `apple-health::on-import-finished` — observe the outcome and record counts for one import.

## Observing events

Use the id returned by `apple-health::import`.

```ts
iii.registerFunction("consumer::finished", handleImport);
iii.observe(
  {
    function_id: "apple-health::on-import-finished",
    capture: ["input"],
    filters: { "input.import": { $eq: id } },
  },
  "consumer::finished"
);
```

Check `apple-health::imports::get` once the observer is active and again after a restart or missed event. Ignore duplicate `event_id` values. Read the progress for details on `done`, `failed` or `cancelled`.
