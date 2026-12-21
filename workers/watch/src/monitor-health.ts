import { Effect, Exit } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";

import { heartbeat } from "./alarms.ts";
import { deliveryFailed } from "./dispatch.ts";
import type { Monitor } from "./monitor.ts";

interface Sample {
  readonly checkedAt: number;
  readonly healthy: boolean;
}

const outstandingFailure = Effect.gen(function* deliveryAlarm() {
  const sql = yield* SqlClient.SqlClient;
  const failed =
    yield* sql`SELECT 1 FROM watch_outbox WHERE status <> 'sent' AND failed_at IS NOT NULL LIMIT 1`;
  return failed.length > 0;
});

const publish = (config: Monitor, sample: Sample) =>
  Effect.gen(function* publishHealth() {
    yield* check(config.token);
    if (config.delivery && config.observe) {
      // The sender owns the file and independently checks dispatch stalls.
      config.observe(sample);
      return;
    }
    const failed = yield* config.delivery ? deliveryFailed : outstandingFailure;
    yield* heartbeat(config.healthFile, { ...sample, deliveryFailed: failed });
  });

// One non-overlapping schedule per generation. Send capacity immediately,
// but never let a broken alarm evaluator keep a green heartbeat indefinitely.
// Recovery requires a full tick and never advances the sample timestamp.
export const monitorHealth = (config: Monitor) => {
  let failures = 0;
  return () => {
    let current: Sample | undefined;
    const start = (sample: Sample) => {
      current = sample;
      return publish(
        config,
        failures >= 2 ? { ...sample, healthy: false } : sample
      );
    };
    const finish = (exit: Exit.Exit<boolean, unknown>) =>
      Effect.gen(function* finishCheck() {
        const held = failures >= 2;
        failures =
          Exit.isSuccess(exit) && exit.value ? 0 : Math.min(2, failures + 1);
        if (!current) {
          return;
        }
        // Direct delivery checks (without the background sender) also
        // refresh the queue flag after any newly recorded incidents.
        const unhealthy = failures >= 2;
        if (held !== unhealthy || (config.delivery && !config.observe)) {
          yield* publish(config, {
            ...current,
            healthy: current.healthy && !unhealthy,
          });
        }
      });
    return { start, finish };
  };
};
