---
name: disk-warning
description: >-
  Check whether the root disk warning ran recently and whether it could reach the person.
---

# disk-warning

The schedule reads available space and sends new warnings through `notify::send`.

## When to Use

- Check the last reading and delivery flag when investigating low disk space.

## Boundaries

- A missing or stale reading gives no assurance of free space. A failed delivery needs attention.
- Only cron runs the check. The worker never removes anything. A folder total cannot tell you which files are safe to remove.

## Functions

- `disk-warning::status` — last check time in epoch milliseconds, bytes free, pressure level and delivery failure flag
