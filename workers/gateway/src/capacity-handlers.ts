// The runway's read, the readings it is taken from, and the timer that takes them.
import { Clock, Effect, Layer } from "effect";
import { call, EvlogLogger, implement, saidOnce } from "iii-effect";

import { directoryKey, emailOf, readAccounts, toAccount } from "./accounts.ts";
import { ruleAccount } from "./balance-rule-output.ts";
import { ruleWindow } from "./balance-rule.ts";
import {
  CapacityReadFailure,
  capacityRunway,
  capacitySample,
} from "./capacity-contract.ts";
import { keepSample, readSamples } from "./capacity-store.ts";
import { runwayOf } from "./capacity.ts";
import type { SampledAccount } from "./capacity.ts";
import { findInstance } from "./destinations.ts";
import { DialReadings } from "./dial-readings.ts";
import { UnknownInstance } from "./failures.ts";
import { present } from "./fields.ts";
import { connect } from "./management.ts";
import { settings } from "./settings.ts";

const unreadable = () =>
  new CapacityReadFailure({
    message: "The gateway could not read or keep its capacity readings.",
  });

export const capacityRunwayLive = implement(
  capacityRunway,
  ({ instance: name, kind }) =>
    Effect.gen(function* runwayHandler() {
      const log = yield* EvlogLogger;
      const { capacityPaceHours, instances } = yield* settings.get;
      const instance = findInstance(instances, name);
      if (instance === undefined) {
        return yield* new UnknownInstance({
          instance: name ?? "",
          known: instances.map((candidate) => candidate.name),
        });
      }
      const samples = yield* readSamples(instance.name).pipe(
        Effect.mapError(unreadable)
      );
      const now = yield* Clock.currentTimeMillis;
      const kinds =
        kind === undefined
          ? [
              ...new Set(
                samples.flatMap(({ accounts }) =>
                  accounts.map((account) => account.kind)
                )
              ),
            ].toSorted()
          : [kind];
      const runways = kinds.map((each) =>
        runwayOf(samples, each, now, capacityPaceHours)
      );
      log.set({
        gateway: {
          capacity: runways.map(({ dryAt, kind: of, status }) => ({
            kind: of,
            status,
            ...present({ dryAt }),
          })),
          instance: instance.name,
        },
      });
      return {
        calculatedAt: new Date(now).toISOString(),
        instance: instance.name,
        kinds: runways,
      };
    })
);

export const capacitySampleLive = implement(capacitySample, () =>
  Effect.gen(function* sampleHandler() {
    const log = yield* EvlogLogger;
    const { balance, capacityPaceHours, instances } = yield* settings.get;
    const { meters } = yield* DialReadings;
    let accounts = 0;
    for (const instance of instances) {
      const connection = yield* connect(instance.name).pipe(
        Effect.mapError(unreadable)
      );
      const { entries } = yield* readAccounts(connection, false).pipe(
        Effect.mapError(unreadable)
      );
      const listed = entries.map((entry) => ({
        ...toAccount(connection.instance, entry),
        ...present({ email: emailOf(entry) }),
      }));
      const sampled: SampledAccount[] = listed.map((account) => {
        const window = ruleWindow(ruleAccount(account), balance.window);
        return {
          available: account.available,
          index: account.index,
          kind: account.kind,
          label: account.label,
          ...present({
            resetsAt: window?.resetsAt,
            usedPercent: window?.usedPercent,
          }),
        };
      });
      const at = yield* Clock.currentTimeMillis;
      yield* keepSample(
        instance.name,
        {
          accounts: sampled,
          at,
          meters: meters(listed, directoryKey(connection.instance)),
        },
        capacityPaceHours
      ).pipe(Effect.mapError(unreadable));
      accounts += sampled.length;
    }
    log.set({
      gateway: { capacity: { accounts, instances: instances.length } },
    });
    return { accounts, instances: instances.length };
  })
);

const MINUTE_MS = 60_000;

/** Take a reading every capacitySampleMinutes; 0 waits a minute and looks again. */
export const capacitySamplerLayer = Layer.effectDiscard(
  Effect.gen(function* sampler() {
    const once = Effect.gen(function* tick() {
      const { capacitySampleMinutes } = yield* settings.get;
      if (capacitySampleMinutes > 0) {
        yield* call(capacitySample, {}).pipe(
          saidOnce("the capacity reading", { say: "kind" })
        );
      }
      yield* Effect.sleep(Math.max(1, capacitySampleMinutes) * MINUTE_MS);
    });
    yield* Effect.forever(once).pipe(Effect.forkScoped);
  })
);
