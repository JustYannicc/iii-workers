import { Effect, Exit, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";

import type { HealthSample } from "./alarms.ts";
import { heartbeat } from "./alarms.ts";
import { deliveryFailed } from "./dispatch.ts";
import type { Monitor } from "./monitor.ts";
import type { planningPressure } from "./planning-pressure.ts";

const outstandingFailure = Effect.gen(function* deliveryAlarm() {
  const sql = yield* SqlClient.SqlClient;
  const failed =
    yield* sql`SELECT 1 FROM watch_outbox WHERE status <> 'sent' AND failed_at IS NOT NULL LIMIT 1`;
  return failed.length > 0;
});

const publish = (config: Monitor, sample: HealthSample) =>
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
export const monitorHealth = (
  config: Monitor,
  pressure: ReturnType<typeof planningPressure>
) => {
  const writes = Semaphore.makeUnsafe(1);
  let active = false;
  let skipped = false;
  let failures = 0;
  let latest: HealthSample | undefined;
  let publishedHealthy: boolean | undefined;
  const send = (sample: HealthSample, healthy: boolean) => {
    const planningWarning = pressure.warning(sample.checkedAt);
    return publish(config, {
      ...sample,
      healthy,
      ...(planningWarning !== undefined && !sample.mode && { planningWarning }),
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          latest = sample;
          publishedHealthy = healthy;
          pressure.published(sample.checkedAt);
        })
      )
    );
  };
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
  const report = (sample: HealthSample) =>
    writes.withPermit(
      Effect.suspend(() => {
        if (latest && latest.checkedAt > sample.checkedAt) {
          return Effect.void;
        }
        return send(sample, sample.healthy && failures < 2);
      })
    );
  const finish = (overlap: boolean, exit: Exit.Exit<boolean, unknown>) =>
    writes.withPermit(
      Effect.gen(function* finishCheck() {
        if (!overlap) {
          if (!Exit.isSuccess(exit) || !exit.value) {
            failures = Math.min(2, failures + 1);
          } else if (!skipped) {
            failures = 0;
          }
          active = false;
        }
        // A skipped evaluation counts even if that minute's read failed.
        // Correct the last published sample without advancing its clock.
        if (!latest) {
          return;
        }
        const healthy = latest.healthy && failures < 2;
        if (
          publishedHealthy !== healthy ||
          (config.delivery && !config.observe)
        ) {
          yield* send(latest, healthy);
        }
      })
    );
  return { begin, report, finish };
};
