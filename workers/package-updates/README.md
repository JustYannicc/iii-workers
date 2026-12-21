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

A missing or invalid report returns null. Use a null latest version for a failed lookup or a standing pin. An empty list and empty message mean the last check found no pending releases.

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

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `package-updates::history` | Reads updater outcomes within a time window | `HistoryUnavailable` if state cannot be read |
| `package-updates::status` | Reads one report, or null if unavailable | `CallFailed` |

## Permissions

The bundled permissions allow agents to read status. They do not grant history access. The configuration hook is for the configuration worker.

## Console page

Updates lists current versions, pending releases and the reason for each wait. Refresh reads the stored report again.

## Observability

The wide event records whether a report was available and how many entries it contained. A history read records coverage and the number of returned events.
