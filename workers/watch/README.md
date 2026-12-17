# watch

Estimate when a model provider will run short. Replay anonymous minute readings with reservations, overlapping limits and independent resets.

## Install

```sh
iii call compose::add worker=watch
```

## Quickstart

```sh
iii call watch::runway '{"provider":"example","now":3600000,"history":[]}'
```

With no readings there is no exhaustion estimate. Pass a chronological series of minute readings, each with a UTC millisecond timestamp (`at`) and an array of `routes`. Use opaque synthetic account and bucket labels. Give every route drawing on the same balance the same bucket label. A second key adds no capacity.

## Configuration

No settings. The simulation reads only its arguments.

## Functions

| Function | Result |
| --- | --- |
| `watch::runway` | Provider health, paid and healthy counts, first unmet minute, next reset, deficit and unit |

The forecast uses the higher observed consumption rate over 15 and 60 minutes and simulates the next 48 hours. Each window has its own limit, remaining balance, reserved units, refill period and reset time. A refill replenishes only its bucket. Report spend and rate windows separately for metered routes. A missing reading or ambiguous reset can leave the forecast unknown. Simulation results never trigger delivery or change a subscription.

## Permissions

Agents can run a simulation. It has no access to stored readings.
