---
name: health
description: >-
  A person's health and body data (sleep, steps, heart rate, HRV, weight, workouts, tooth brushing and more) from every device they use, read as one set of primitives kept in the engine. Reach for it to read samples, daily values, nights of sleep and workouts over any stretch of history, or to see what changed since you last looked.
---

# health

The health layer: every source (a Withings sleep mat, a Fitbit band through Google Health, an Apple Health export, a phone reading Health Connect) is translated into one vocabulary of kinds with one unit each, kept in the engine's database and synced on a schedule. Reading never calls a vendor, so history is there however far back it was recorded, and two devices measuring the same thing are kept apart: a day's value comes from the source first in the person's priority, never two added together.

Every record has a day: the date where and when the person lived it, from the offset or time zone the source gave. Sleep belongs to the day it ended on, workouts and samples to the day they started on.

## When to Use

- Computing anything over a person's health history (a score, a trend, a weekly summary): read `health::daily::list` for values per day, `health::sleep::list` for nights, `health::workouts::list` for training.
- Keeping such a computation current: keep the cursor `health::changes::list` returns, and on the next run read only the days it names. Or observe `health::on-changed`.
- Checking where data came from, or whether a history arrived (an Apple Health transfer, a device change): `health::coverage` lists each source's kinds with first and last day.

## Boundaries

- Records from a client that reads what only it can (Health Connect on a phone, a toothbrush over Bluetooth) come in through that client's own worker, which calls `health::ingest`. Never call it yourself.
- Check `source_status` on data reads before describing a gap. Report `incomplete` and its reason, and compare `last_delivered_at` with the period asked about even if the last check succeeded.
- It reads what sources handed in; it calls no vendor itself. `health::sync` asks every source to pull now; a source that needs a sign-in comes back `failed` with its sign-in link.
- Values are in the kind's own unit (`health::kinds::list`): kg, m, kcal, bpm, ms, %, °C, seconds for tooth brushing. A source's own extra numbers (Withings' snoring seconds, a brush's coverage) are in `details`, by the source's own names.
- `health::daily::list` picks one source per day by the `priority` setting and lists every source's value beside it; choose differently from `sources` if you need to.
- Records are matched by key per provider and account: handing the same record in again changes nothing. `health::ingest` takes at most 5000 records per call.
- Days, nights and workouts are read at most 400 days at a time; read a longer history in parts. Samples and changes page at 250 by default.
- Forgetting deletes for good; a `forgotten` change in `health::changes::list` names the source and its days, so read those days again.
- Settings (entry `health`) are changed by a person in iii; do not call `health::on-config-change`.
- `health::sync` and the two `::forget` functions refuse a call with a field they do not take ("it takes no field …") and change nothing: correct the name and call again.

## Functions

- `health::kinds::list` — the kinds of measurement with their units and how a day of each adds up.
- `health::sources::list` — every provider, account and device that handed data in, with the ids other functions filter on.
- `health::samples::list` — one kind's samples between two days, oldest first; page on with `next`.
- `health::daily::list` — values per day for some kinds: the preferred source's, and every source's.
- `health::sleep::list` — nights that ended between two days: stage seconds, score, details, and spans with `stages: true`; `chosen` marks the preferred source's night.
- `health::sleep::stats` — derived sleep readings over windows of days (14 and 90 unless given): debt against the sleep_need_minutes setting, bed and wake times, regularity 0–100, averages. Nights without a record count as no data, never as zero sleep.
- `health::workouts::list` — workouts that started between two days, optionally one activity.
- `health::coverage` — per source and kind, the first and last day, days covered and count.
- `health::changes::list` — what changed since a cursor, with each record's day and kind; keep the returned cursor.
- `health::ingest` — hand in samples, daily values, sleep, workouts or deletions from a pushing source; the provider is the calling worker, and a call from no worker is refused.
- `health::sync` — pull every source on the engine now (every worker serving `<provider>::health::pull`); says per source whether it is done, has more, or failed and why.
- `health::sources::forget` — delete everything a provider (or one account of it) handed in, values and devices included; needs a person's approval.
- `health::everything::forget` — delete everything the layer keeps, with `confirm: "forget everything"`; only when the person asks for it.
- `health::on-source-changed` — observe failures and recoveries by provider, deduplicate by `event_id` and check `health::sources::list` if a signal was lost.
- `health::on-changed` — health's own signal after a change, at most once and possibly lost; observe it, never call it (see below).

## Observing events

`health::on-changed` is a signal of the moment: raised at most once after a write that changed something, and it may be lost. Its input names the provider, the kinds (and `sleep`, `workout`), the first and last day, and the cursors before and after; never a value. `health::changes::list` from `after` is the record: read it to be sure of everything.

```ts
worker.registerFunction("score::health-changed", async ({ input }) => {
  // input: { provider, kinds, first, last, after, cursor, changed }
  await recompute(input.first, input.last, input.kinds);
  return null;
});
worker.observe(
  {
    function_id: "health::on-changed",
    filters: { "input.kinds": { $any: { $eq: "steps" } } },
  },
  "score::health-changed"
);
```
