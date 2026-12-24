# package-updates

Read recent updater outcomes and the latest deployment update report from iii's state worker. The Updates page and settings panel show the latest report. This worker never installs packages.

## Install

```sh
iii call compose::add worker=package-updates
```

Run the state worker and configure your updater to write a public report to scope `iii-update`, key `packages`. Use a timestamp with a time zone. Write only release metadata and display text suitable for all callers.

## Quickstart

```sh
iii call package-updates::status
```

Example report

```json
{
  "checkedAt": "2026-06-05T08:00:00Z",
  "message": "",
  "packages": [
    {
      "name": "sample",
      "current": "1.0.0",
      "latest": "1.1.0",
      "reason": "Minor release awaiting review."
    }
  ]
}
```

iii's Workers page shows a reason beside Update and drops a whole report that breaks its limits, so `status` holds them: a reason over 500 characters is cut and ends in `…`, only the first 1,000 entries are kept, and an entry without a name, a current version or a reason, or with an empty latest version, is left out. The other entries stay. If none can be read, the whole report is null, since an empty list means that nothing is pending.

A missing report, or one whose time has no time zone, returns null. Use a null latest version for a failed lookup or a standing pin. An empty list and empty message mean the last check found no pending releases.

## Configuration

No settings. The configuration panel shows worker status and the latest report together. Change the policy in the updater.

## Recent updater activity

```sh
iii call package-updates::history --json '{"from":1780646400000,"to":1780646460000}'
```

Use Unix milliseconds for an inclusive start and exclusive end, at most seven days apart. The worker reads the first 100 records from `iii-update` / `history` in stored order. The updater writes this array newest first on a best-effort basis. It can miss a run or drop older records. Coverage is `partial` if any outcome is known and `unknown` otherwise. An empty result cannot establish that nothing changed.

Each record needs a whole-second ISO timestamp with an offset or Z, an event, a level and a summary. For example, the following record yields one change with the package name, previous version and next version.

```json
{
  "time": "2026-06-05T08:00:10Z",
  "event": "applied",
  "level": "info",
  "summary": "sample 1.0.0 -> 1.0.1 (ready after 3s)"
}
```

Use `outcome` to interpret each event. Only an `applied` outcome carries changes. It requires an informational completion line in the form above, with comma-separated transitions for a batch, distinct package names, numeric three-part versions and fewer than 2,000 characters. A truncated or ambiguous completion has outcome `unknown`. These records describe what the updater recorded at that moment. They cannot confirm today's installed versions or identify changes made separately through Compose.

Report-only checks and release notices are `reported`. Holds during a run and skipped runs are `skipped`. Rollbacks, backup failures and error-level reports are `failed`. Unknown events lose their original name. Invalid records and times are omitted.

Keep the state writer trusted and the package names and versions suitable for callers. The worker omits raw summaries, notes and failure text. The state worker still receives the full history on a read. Check trace payload handling there before storing sensitive data.

## Events

| Event | Reports |
| --- | --- |
| `package-updates::on-changed` | The report `package-updates::status` answers changed, was replaced or was cleared: `cause`, `report` or `observer` |

It says that something changed and not what: read `package-updates::status` again when it comes. Writing the same report again raises nothing; a new check time is a change. When an observer becomes active the event is raised once more with the cause `observer`, for every observer, so a change made while the new one was setting up is not missed. After the engine restarted that is not certain: read `status` again when the connection comes back, as iii's page does.

iii's Workers page observes it to refresh its notes. It is raised only while something observes it, and nothing is kept for an observer that is away. It follows `state::on-changed`, so it stays silent about new reports while the state worker's `events_enabled` is off.

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `package-updates::history` | Reads updater outcomes within a time window | `HistoryUnavailable` if state cannot be read |
| `package-updates::status` | Reads one report, or null if unavailable | `CallFailed` |

## Permissions

The bundled permissions allow agents to read status. They do not grant history access. The configuration hook is for the configuration worker, `package-updates::look-again` for the state worker and the engine, and only this worker calls `package-updates::on-changed`.

## Console page

Updates lists current versions, pending releases and the reason for each wait. Refresh reads the stored report again.

## Observability

The wide event records whether a report was available, how many entries it contained and how many were left out (`updates.left_out`). A history read records coverage and the number of returned events.
