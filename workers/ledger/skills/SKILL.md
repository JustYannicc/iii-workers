---
name: ledger
description: Check whether private pooled usage maintenance is enabled and whether its last run succeeded.
---

# ledger

Ledger maintains restricted usage summaries and historical API prices for a trusted gateway. Only its maintenance state is public.

## When to Use

- Check whether the worker is enabled or waiting for its first scheduled run.
- Check the last maintenance result when price comparisons are stale.

## Boundaries

- Never submit prompts, responses, identities or usage through an engine call.
- Read privacy-approved usage in the gateway's authorized report.
- Maintenance requires the active writer lease and a scheduled tick.

## Functions

- `ledger::status` — read the maintenance state.
- `ledger::maintain` — expire old records and refresh public rates when due, on schedule only.
