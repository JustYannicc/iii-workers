---
name: apple-health
description: >-
  Imports a person's Apple Health export (export.zip from the iPhone Health app) once into the health layer, from iii's storage or a path on the worker's machine, and reports what came over per kind and for which days. Use it when a person wants their Apple Health history in the health worker, asks whether an import finished, or whether their older Apple Health data ever reached Google; to read health data, use the health worker.
---

# apple-health

Apple Health has no API a server can read, so its history comes in as an export: the person makes `export.zip` on their iPhone, puts it into a `storage` bucket or onto the worker's machine, and this worker streams it into the `health` layer through `health::ingest`. An import runs in the background, one at a time, and can take a long while for years of data (an export of up to about 4 GB). Records keep stable keys, so importing the same export twice is safe and a newer one adds what is new. Importing never deletes: a record deleted or edited in Apple Health, or a night grouped differently after `sleep_gap_minutes` changed, stays in the layer beside the newer data.

## When to Use

- A person wants their Apple Health history in the health layer: `apple-health::import` with `object` (`bucket` and `key`) or `path` (absolute, on the worker's machine), then follow it with `apple-health::imports::get`.
- A person has no export yet: tell them to open the Health app on the iPhone that holds their history (or one restored from iCloud with Health on), tap the profile picture, then Export All Health Data, and put the zip into a storage bucket.
- A person asks how an import is going or whether it finished: `apple-health::imports::get`; without the id, `apple-health::imports::list`, newest first.
- A person asks which years came over: `by_kind` in the progress has, per kind (and `sleep`, `workout`), the count and the first and last day.
- A person asks whether their Apple Health data ever reached Google: compare this import's `by_kind` first days with `health::coverage` for provider `google-health`, sources whose `app` starts with `health_kit`. The Google Health iOS app copies only three months of history.
- A person asks why a type is missing: `skipped_by_type` names the Apple types that were not imported and how many.

## Boundaries

- It imports once per call; it does not follow Apple Health afterwards. A newer export needs another import.
- It cannot fetch the export from the phone or from iCloud: a person makes it and puts it where the worker can read it.
- One import at a time: `ImportRunning` names the running one; wait for it with `apple-health::imports::get`.
- `ImportRefused` says what to fix: give exactly one of `object` and `path`; a path must be absolute and on the worker's machine; a 404 from storage means the bucket or key is wrong; a bad `time_zone` setting is for a person to correct.
- An import that ends `failed` says why in `reason`. Importing the same export again is safe and the usual remedy; a reason saying the export is cut short needs the person to make or copy it again.
- To make the layer match a newer export, with deletions and edits: `health::sources::forget` with provider `apple-health`, then import the newest export again. Ask the person first; it deletes everything this worker handed in.
- Routes, ECGs, clinical records, audiograms and Me characteristics (date of birth, sex, blood type) are not imported; the health layer has no shape for them.
- It writes nothing back to Apple Health. To undo an import, `health::sources::forget` with provider `apple-health`.
- To read the data, use the `health` worker's functions; this worker only reports what it handed in.
- The settings (batch size, skipped types, sleep gap, time zone) are for a person to change in iii (entry `apple-health`); do not call `apple-health::on-config-change`.

## Functions

- `apple-health::import` — start importing an export from `object` or `path`; returns the import's id at once. Waits for a person's approval when an agent calls it.
- `apple-health::imports::get` — an import's progress: status, bytes, records seen, sent and refused, per kind the first and last day, what was skipped by type, and `reason` when it failed.
- `apple-health::imports::list` — every import, newest first, with its progress.
