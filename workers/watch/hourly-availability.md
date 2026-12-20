# Hourly service availability

Measure the share of successful scheduled checks for one service from a separately supplied history. Each row covers a completed UTC hour. A missing check leaves that hour unknown, even if every observed check succeeded. Known failures remain in the counts.

## Run offline

From the repository root with Node 26.15.0 and the installed dependencies, run this anonymous two-hour example.

```sh
node workers/watch/src/check-hourly-availability.ts <<'JSON'
{
  "schema": "watch-hourly-availability-v1",
  "source": "independent-service-checks",
  "from": 0,
  "to": 7200000,
  "asOf": 7200000,
  "schedule": {"intervalMs": 1800000, "offsetMs": 0},
  "checks": [
    {"scheduledAt": 0, "checkedAt": 0, "failed": false},
    {"scheduledAt": 1800000, "checkedAt": 1800000, "failed": true},
    {"scheduledAt": 3600000, "checkedAt": 3600000, "failed": true}
  ]
}
JSON
```

The first hour is mixed with availability 0.5. The second hour has one observed failure and one missing check, so availability is null.

## Supply independent observations

Use one service, one fixed schedule and one definition of success throughout the range. Before collecting data, choose the service check, its timeout, the failure rule and its cadence independently of requests and available quota. Supply only that check stream. Exclude readiness, heartbeat files, quota balances, request outcomes, activity, account identifiers and payloads. The source label is a caller assertion. The command cannot verify provenance, detect a mislabeled stream or establish that all results have arrived.

All timestamps are nonnegative UTC epoch milliseconds. Use whole numbers through 8640000000000000. The range includes `from` and excludes `to`. Both are UTC hour boundaries, 1–168 hours apart. The supplied cutoff `asOf` must reach the end of the range. Partial or unfinished ranges are rejected. The command never consults the host clock.

Set `intervalMs` from 1000 through 3600000. The first scheduled check after or at the epoch is `offsetMs`, from zero up to but excluding the interval. The cadence continues across hour and file boundaries. For a check at second 15 every minute use 60000 and 15000. Declare the schedule even when there are no checks.

Each `scheduledAt` must be an expected instant in the range. Its result time `checkedAt` must fall at or after that instant, before the next slot and in the same UTC hour. Out-of-window, early, late and off-schedule records invalidate the input. A repeated slot counts once. Any failure wins regardless of arrival order. Missing results stay missing. Rerun with a corrected history if late data arrives.

## Read the result

The only output on success is a JSON object with `hours` in ascending order. Each has `from`, `to`, `expected`, `observed`, `failed`, `missing`, `state` and `availability`. With full coverage the state is `available`, `mixed` or `unavailable` for zero, some or all checks failed. Availability is the fraction of successful slots. With gaps the state is `unknown` and the fraction is null. This measures scheduled check outcomes. It cannot establish continuous uptime between observations.

Use a single UTF-8 JSON document up to 2 MiB with at most 32,768 checks. Use JSON.stringify spelling for strings and integers. Indentation and line breaks are fine. Split larger histories at whole UTC hours. Unexpected fields or duplicate keys are rejected. Exit 0 returns a calculation, including unknown hours. Exit 1 rejects input. Exit 2 indicates unexpected arguments or an I/O failure. Diagnostics omit input values. The source command starts no worker and stores no history.
