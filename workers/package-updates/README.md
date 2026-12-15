# package-updates

Read the latest deployment update report from iii's state worker and see the same report in the Updates page and settings panel. This worker never installs packages.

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

No settings. The configuration panel displays the report. Change the policy in the updater.

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `package-updates::status` | Reads one report, or null if unavailable | `CallFailed` |

## Permissions

The status read is available to agents. The configuration hook is for the configuration worker.

## Console page

Updates lists current versions, pending releases and the reason for each wait. Refresh reads the stored report again.

## Observability

The wide event records whether a report was available and how many entries it contained.
