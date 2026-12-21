import { Effect, Exit, Semaphore } from "effect";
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

// Only the alarm evaluator owns the long-running work. Every fire still
// samples capacity. Serialize file writes and never let an old completion
// restore health or replace a newer sample after a skipped evaluation.
export const monitorHealth = (config: Monitor) => {
  const writes = Semaphore.makeUnsafe(1);
  let active = false;
  let skipped = false;
  let failures = 0;
  let latest: Sample | undefined;
  const begin = () => {
    if (active) {
      skipped = true;
      failures = Math.min(2, failures + 1);
      return true;
    }
    active = true;
    skipped = false;
    return false;
  };
  const report = (sample: Sample) =>
    writes.withPermit(
      Effect.suspend(() => {
        if (latest && latest.checkedAt > sample.checkedAt) {
          return Effect.void;
        }
        latest = sample;
        return publish(config, {
          ...sample,
          healthy: sample.healthy && failures < 2,
        });
      })
    );
  const finish = (overlap: boolean, exit: Exit.Exit<boolean, unknown>) => {
    if (overlap) {
      return Effect.void;
    }
    return writes.withPermit(
      Effect.gen(function* finishCheck() {
        const held = failures >= 2;
        if (!Exit.isSuccess(exit) || !exit.value) {
          failures = Math.min(2, failures + 1);
        } else if (!skipped) {
          failures = 0;
        }
        active = false;
        if (!latest) {
          return;
        }
        const unhealthy = failures >= 2;
        if (held !== unhealthy || (config.delivery && !config.observe)) {
          yield* publish(config, {
            ...latest,
            healthy: latest.healthy && !unhealthy,
          });
        }
      })
    );
  };
  return { begin, report, finish };
};
