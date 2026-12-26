// The runway's read, the readings it is taken from, and the timer that takes them.
import { Clock, Effect, Layer } from "effect";
import {
  call,
  EvlogLogger,
  failureKind,
  implement,
  saidOnce,
} from "iii-effect";

import { AccountChanges } from "./account-changes.ts";
import { directoryKey, emailOf, readAccounts, toAccount } from "./accounts.ts";
import { ruleAccount } from "./balance-rule-output.ts";
import { ruleWindow } from "./balance-rule.ts";
import {
  CapacityReadFailure,
  capacityRunway,
  capacitySample,
} from "./capacity-contract.ts";
import { takeBackOver, tellDryAccounts } from "./capacity-notice.ts";
import { outlookOf } from "./capacity-outlook.ts";
import type { Ahead } from "./capacity-outlook.ts";
import { lastQuotas, needsPerson, quotaOf } from "./capacity-quota.ts";
import {
  keepSample,
  keepTrail,
  readSamples,
  readTrail,
} from "./capacity-store.ts";
import { runwayOf } from "./capacity.ts";
import type { SampledAccount } from "./capacity.ts";
import { findInstance } from "./destinations.ts";
import { DialReadings } from "./dial-readings.ts";
import { UnknownInstance } from "./failures.ts";
import { present } from "./fields.ts";
import { allowanceOf } from "./limits-allowances.ts";
import { connect } from "./management.ts";
import { settings } from "./settings.ts";

const unreadable = () =>
  new CapacityReadFailure({
    message: "The gateway could not read or keep its capacity readings.",
  });

const MINUTE_MS = 60_000;
const iso = (at: number) => new Date(at).toISOString();

/** Only the outlook needs the days before: without them everything else goes on. */
const withoutTrail =
  <Instead>(what: string, instead: Instead) =>
  <A, E, R>(trail: Effect.Effect<A, E, R>) =>
    trail.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(what, failureKind(cause)).pipe(Effect.as(instead))
      )
    );

export const capacityRunwayLive = implement(
  capacityRunway,
  ({ instance: name, kind }) =>
    Effect.gen(function* runwayHandler() {
      const log = yield* EvlogLogger;
      const { capacityPaceHours, capacitySampleMinutes, instances } =
        yield* settings.get;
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
      const readAt = samples.at(-1)?.at;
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
      const trail = yield* readTrail(instance.name).pipe(
        withoutTrail("the days before were not read", [])
      );
      const changedAt = (yield* AccountChanges).get(instance.name);
      // What was worked out before an account changed is over until the accounts are read again.
      const isOver =
        changedAt !== undefined && readAt !== undefined && changedAt >= readAt;
      const runways = kinds.map((each) => {
        const ahead: Ahead = isOver
          ? { noOutlook: "account-changed" }
          : outlookOf({
              freshMs: 2 * capacitySampleMinutes * MINUTE_MS,
              kind: each,
              now,
              samples,
              trail,
            });
        return {
          ...runwayOf(samples, each, now, capacityPaceHours),
          ...ahead,
        };
      });
      log.set({
        gateway: {
          capacity: runways.map(
            ({ dryAt, kind: of, noOutlook, outlook, status }) => ({
              kind: of,
              status,
              ...present({ dryAt, outlook: outlook?.status ?? noOutlook }),
            })
          ),
          instance: instance.name,
        },
      });
      return {
        calculatedAt: iso(now),
        instance: instance.name,
        kinds: runways,
        ...present({ readAt: readAt === undefined ? undefined : iso(readAt) }),
      };
    })
);

export const capacitySampleLive = implement(capacitySample, () =>
  Effect.gen(function* sampleHandler() {
    const log = yield* EvlogLogger;
    const { balance, capacityPaceHours, instances } = yield* settings.get;
    const { meters } = yield* DialReadings;
    let accounts = 0;
    const read: string[] = [];
    const readOne = Effect.fnUntraced(function* readOne(
      instance: (typeof instances)[number]
    ) {
      const connection = yield* connect(instance.name).pipe(
        Effect.mapError(unreadable)
      );
      // Before the list is asked for: a change made while it is on its way is later than this reading.
      const at = yield* Clock.currentTimeMillis;
      const { entries } = yield* readAccounts(connection, false).pipe(
        Effect.mapError(unreadable)
      );
      const listed = entries.map((entry) => ({
        ...toAccount(connection.instance, entry),
        ...present({ email: emailOf(entry) }),
      }));
      const last = lastQuotas(
        yield* readSamples(instance.name).pipe(Effect.mapError(unreadable))
      );
      const counted = new Set<string>();
      const sampled: SampledAccount[] = listed.map((account) => {
        const window = ruleWindow(ruleAccount(account), balance.window);
        const quota = quotaOf(account, at, last.get(account.index));
        const allowance = allowanceOf(account);
        const out = counted.has(allowance) || needsPerson(account);
        if (!out) {
          counted.add(allowance);
        }
        return {
          available: account.available,
          index: account.index,
          kind: account.kind,
          label: account.label,
          quota,
          ...present({
            out: out ? (true as const) : undefined,
            resetsAt: window?.resetsAt,
            usedPercent: window?.usedPercent,
          }),
        };
      });
      const sample = {
        accounts: sampled,
        at,
        meters: meters(listed, directoryKey(connection.instance)),
      };
      yield* keepSample(instance.name, sample, capacityPaceHours).pipe(
        Effect.mapError(unreadable)
      );
      yield* keepTrail(instance.name, sample).pipe(
        withoutTrail("the hour was not kept for the days to come", undefined)
      );
      accounts += sampled.length;
      read.push(instance.name);
    });
    const all = yield* Effect.exit(
      Effect.forEach(instances, readOne, { discard: true })
    );
    // After every reading is kept, so that a slow queue costs none; also where one cannot be read.
    let warned = 0;
    for (const name of read) {
      warned += yield* tellDryAccounts(
        name,
        instances.length > 1 ? name : undefined
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "accounts running out were not looked at",
            failureKind(cause)
          ).pipe(Effect.as(0))
        )
      );
    }
    yield* takeBackOver(read).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "warnings that are over were not taken back",
          failureKind(cause)
        )
      )
    );
    log.set({
      gateway: { capacity: { accounts, instances: instances.length, warned } },
    });
    yield* all;
    return { accounts, instances: instances.length };
  })
);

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
