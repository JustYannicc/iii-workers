---
name: watch
description: Estimate when a model provider may run short from a series of anonymous quota readings.
---

# watch

Use this worker to replay a provider's minute readings before changing capacity. It simulates the next two days and reports the first shortfall.

## When to Use

- Check whether a reset can cover current demand.
- Compare available quota with reservations and overlapping limits.

## Boundaries

- Use synthetic labels for accounts and buckets. Keep the same label across keys that share a limit.
- A missing estimate does not mean capacity is sufficient. Check the state and collect fresh readings.
- Simulations send no alerts and make no purchases.

## Functions

- `watch::runway` — Forecast one provider from a history of minute readings and a reference time in UTC milliseconds.
