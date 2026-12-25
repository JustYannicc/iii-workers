// The event on a test worker: accounts as connect lists them, each a person at a Vercel in memory,
// and what was raised, asked and logged. It lives through a test, so one look goes on from the last.
import { request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Clock, Duration, Effect, Layer, ManagedRuntime, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  eventText,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";

import { DeploymentChanged, deploymentChanged } from "../src/contracts.ts";
import { deploymentEvents, events as served } from "../src/events.ts";
import { settings } from "../src/settings.ts";
import { fakeVercel } from "./fake-vercel.ts";
import type { FakeOptions, FakeVercel } from "./fake-vercel.ts";

const LONGEST_PAUSE = 1000;
const eventIn = Schema.decodeUnknownSync(DeploymentChanged);

// The pauses between requests pass at once; the worker's own clocks, which wait longer, never ring,
// so only the test looks.
const clockAhead = (ahead: () => number) =>
  Layer.effect(
    Clock.Clock,
    Effect.gen(function* quickPauses() {
      const real = yield* Clock.Clock;
      return {
        currentTimeMillis: real.currentTimeMillis.pipe(
          Effect.map((now) => now + ahead())
        ),
        currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe(),
        currentTimeNanos: real.currentTimeNanos,
        currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe(),
        monotonicTimeNanos: real.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
        sleep: (duration: Parameters<Clock.Clock["sleep"]>[0]) =>
          Duration.toMillis(duration) <= LONGEST_PAUSE
            ? Effect.yieldNow
            : Effect.never,
      };
    })
  );

export interface WorldOptions {
  readonly eventAccounts?: readonly string[];
  /** In place of Vercel's own answer; undefined for that one. */
  readonly instead?: (sent: Sent) => Answer | undefined;
  /** How many seconds Vercel takes over an answer; none unless given. */
  readonly takes?: (sent: Sent) => number;
}

export const eventsWorld = (options: WorldOptions = {}) => {
  const connected = connectAccounts("vercel");
  const vercels = new Map<string, FakeVercel>();
  const sent: Sent[] = [];
  const raised: unknown[] = [];
  const logged: WideEvent[] = [];
  const state = memoryState();
  // How far the worker's own clock has moved on: a minute between looks, or Vercel taking its time.
  let ahead = 0;
  const connect = serve(
    implement(request, (given) =>
      Effect.sync(() => {
        const input = asSent(given);
        const account = input.account ?? "";
        sent.push(input);
        ahead += (options.takes?.(input) ?? 0) * 1000;
        return {
          account,
          labels: [],
          ...(options.instead?.(input) ??
            vercels.get(account)?.answer(input.path, input.query) ?? {
              body: null,
              status: 404,
            }),
        };
      })
    )
  );
  const layer = served.pipe(
    Layer.provide(
      settings.of({
        dueLimit: 1000,
        eventAccounts: options.eventAccounts ?? [],
        eventAttempts: 5,
        pollSeconds: 60,
      })
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(connected.layer),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          made.functionId === deploymentChanged.id
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(made.payload);
                })
              )
            : proceed,
        observed: () => true,
        onEvent: (event) => {
          logged.push(event);
        },
        state,
      })
    ),
    Layer.provideMerge(clockAhead(() => ahead))
  );
  const runtime = ManagedRuntime.make(layer);
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await runtime.runPromise(effect);
  const later = (seconds: number) => {
    ahead += seconds * 1000;
    for (const vercel of vercels.values()) {
      vercel.later(seconds);
    }
  };
  const look = async () => await run(call(deploymentEvents.spec, {}));
  return {
    /** Connects an account: a person at a Vercel of their own. */
    add: (account: string, more: FakeOptions = {}) => {
      const vercel = fakeVercel(more);
      vercels.set(account, vercel);
      connected.add(account);
      connected.change(account, {
        identity: { id: more.user ?? "ada", name: "ada@example.com" },
      });
      return vercel;
    },
    connected,
    dispose: async () => {
      await runtime.dispose();
    },
    /** Every word of the wide events and of the records kept. */
    kept: () => `${eventText(logged)}${JSON.stringify(state)}`,
    /** Moves every clock on. */
    later,
    look,
    /** Looks a minute later, as the worker's clock does. */
    lookNext: async () => {
      later(60);
      return await look();
    },
    /** Looks until nothing is left to read or raise, a second apart; `between` runs before each. */
    lookOn: async (between?: () => void) => {
      for (let looks = 1; looks < 200; looks += 1) {
        between?.();
        // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
        const { more } = await look();
        if (!more) {
          return looks;
        }
        later(1);
      }
      throw new Error("it never came to an end");
    },
    raised,
    run,
    sent,
    state,
    /** Takes what was raised since the last time. */
    take: () => raised.splice(0).map((event) => eventIn(event)),
  };
};
