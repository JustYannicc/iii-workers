---
name: package-updates
description: Read the last package update report and explain pending versions.
---

# package-updates

## When to Use

When someone wants to know why a release has not been installed.

## Boundaries

Report when the check ran. Null means no usable report, and a missing version can indicate a failed lookup. This worker cannot change policy or install a release.

## Functions

- `package-updates::status` gives the last check time, a message and the pending versions with reasons. Call with an empty object.
