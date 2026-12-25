// The event on a test worker: accounts as connect lists them, each with Trello boards in memory, and
// what was raised, asked and logged. It lives through a test, so one look goes on from the last.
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

import { CardChanged, cardChanged } from "../src/contracts.ts";
import { cardEvents, events } from "../src/events.ts";
import { settings } from "../src/settings.ts";
import { ADA, answerFor, fakeBoard, fakeClock } from "./fake-boards.ts";
import type { FakeBoard } from "./fake-boards.ts";

const LONGEST_PAUSE = 900;
const eventIn = Schema.decodeUnknownSync(CardChanged);

/** Where the event keeps an account's cursor. */
export const slotOf = (account: string) => ({
  key: `${cardChanged.id}/${account}`,
  scope: "changes",
});

export interface WorldOptions {
  /** How far this machine's clock went on beside its own time, in milliseconds. */
  readonly ahead?: () => number;
  readonly eventAccounts?: readonly string[];
  /** In place of Trello's own answer; undefined for that one. */
  readonly instead?: (sent: Sent) => Answer | undefined;
}

export const eventsWorld = (options: WorldOptions = {}) => {
  const clock = fakeClock();
  const connected = connectAccounts("trello");
  const people = new Map<string, FakeBoard[]>();
  const sent: Sent[] = [];
  const raised: CardChanged[] = [];
  const logged: WideEvent[] = [];
  const state = memoryState();
  const ahead = options.ahead ?? (() => 0);

  // The pauses between requests pass at once; the worker's own clocks, which wait longer, never
  // ring, so only the test looks.
  const quick = Layer.effect(
    Clock.Clock,
    Effect.gen(function* quickPauses() {
      const real = yield* Clock.Clock;
      const now = () => real.currentTimeMillisUnsafe() + ahead();
      return {
        currentTimeMillis: Effect.sync(now),
        currentTimeMillisUnsafe: now,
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
  const connect = serve(
    implement(request, (asked) =>
      Effect.sync(() => {
        const input = asSent(asked);
        const { account = "" } = input;
        sent.push(input);
        return {
          account,
          labels: [],
          ...(options.instead?.(input) ??
            answerFor(people.get(account) ?? [], clock, input)),
        };
      })
    )
  );
  const layer = events.pipe(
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
        intercept: (asked, proceed) =>
          asked.functionId === cardChanged.id
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(eventIn(asked.payload));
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
    Layer.provideMerge(quick)
  );
  const runtime = ManagedRuntime.make(layer);
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await runtime.runPromise(effect);
  const look = async () => await run(call(cardEvents.spec, {}));
  return {
    /** Connects an account: the person `user`, with this many boards. */
    add: (account: string, user = ADA, boards = 1) => {
      const own = Array.from({ length: boards }, () => fakeBoard(clock));
      people.set(account, own);
      connected.add(account);
      connected.change(account, { identity: { id: user, name: "ada" } });
      const [first] = own;
      if (first === undefined) {
        throw new Error("an account needs a board");
      }
      return { boards: own, first };
    },
    clock,
    connected,
    dispose: async () => {
      await runtime.dispose();
    },
    /** Every word of the wide events, and of what is kept about an account. */
    kept: (account: string) =>
      `${eventText(logged)}${JSON.stringify(
        [slotOf(account), slotOf(`${account}#due`)].map(
          (slot) => state("state::get", slot)?.value
        )
      )}`,
    look,
    /** Looks until nothing is left to read or raise, `meanwhile` between them; how many it took. */
    lookOn: async (meanwhile?: () => void) => {
      for (let looks = 1; looks < 200; looks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
        const { more } = await look();
        if (!more) {
          return looks;
        }
        meanwhile?.();
      }
      throw new Error("the looks never came to an end");
    },
    raised,
    run,
    sent,
    state,
    /** Takes what was raised since the last time. */
    take: () => raised.splice(0),
  };
};
