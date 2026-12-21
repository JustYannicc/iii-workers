---
name: ledger
description: Check whether private pooled usage maintenance is enabled and whether its last run succeeded.
---

# ledger

Ledger maintains restricted usage summaries and historical API prices for a trusted gateway. The gateway can read a limited comparison of complete local days.

## When to Use

- Check whether the worker is enabled or waiting for its first scheduled run.
- Check the last maintenance result when price comparisons are stale.

## Boundaries

- Never submit prompts, responses, identities or usage through an engine call.
- Read usage through the gateway. Missing periods have no publishable figures. Never treat them as zero.
- Maintenance requires the active writer lease and a scheduled tick.

## Functions

- `ledger::status` — read the maintenance state.
- `ledger::usage::report` — gateway only, compare 1, 7, 30 or 90 complete local days with the period before. `UsageUnavailable` means the comparison could not be read.
- `ledger::maintain` — expire old records and refresh public rates when due, on schedule only.
