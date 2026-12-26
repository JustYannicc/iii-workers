// The worker over one long life: accounts on several GitLabs, and a clock that stands until the test moves
// it, for what waits, hangs or comes round again.
import assert from "node:assert/strict";
import { setImmediate as aTurn } from "node:timers/promises";

import { getAccount, listAccounts, request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import { onTestFinished } from "vitest";

import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { as } from "./items-world.ts";

/** Where every test clock begins. */
export const BEGAN = Date.parse("2026-12-20T10:00:00.000Z");

export interface EngineOptions {
  readonly accounts?: () => readonly ReturnType<typeof as>[];
  /** `hangs`: this GitLab never answers. */
  readonly answer: (sent: Sent) => Answer | "hangs";
  /** Served beside the worker's functions. */
  readonly more?: Layer.Layer<never, never, IIIWorker>;
  /** What the engine stand-in does besides, such as saying who observes. */
  readonly stands?: Partial<TestLayerOptions>;
  /** How long GitLab takes for each answer, in seconds of the test's clock. */
  readonly takes?: number;
  /** The clock is the test's. */
  readonly withClock?: boolean;
}

export const engine = ({
  accounts = () => [as("home", "gitlab.com"), as("work", "git.example.com")],
  answer,
  more = Layer.empty,
  stands = {},
  takes = 0,
  withClock = false,
}: EngineOptions) => {
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  let isOver = false;
  /** What a GitLab that hangs answers once the test is over, so that nothing waits for it. */
  const over = Promise.withResolvers<Answer>();
  const connect = serve(
    implement(request, (given) =>
      Effect.suspend(() => {
        const input = asSent(given);
        sent.push(input);
        const answered = answer(input);
        const said = (one: Answer) => ({
          account: input.account ?? "home",
          labels: [],
          redirect: null,
          ...one,
        });
        return answered === "hangs"
          ? Effect.promise(async () => said(await over.promise))
          : Effect.succeed(said(answered)).pipe(
              Effect.delay(`${isOver ? 0 : takes} seconds`)
            );
      })
    ),
    implement(listAccounts, () => Effect.succeed({ accounts: accounts() })),
    implement(getAccount, ({ account }) =>
      Effect.sync(() => {
        const [first, ...others] = accounts();
        assert.ok(first);
        return others.find((one) => one.account === account) ?? first;
      })
    )
  );
  const defaults = Schema.decodeUnknownSync(settings.schema)({});
  const worker = Layer.merge(functions, more).pipe(
    Layer.provide(settings.of(defaults)),
    Layer.provideMerge(connect),
    Layer.provideMerge(
      testLayer({
        // Who asks for what a person approved.
        caller: { worker: "harness" },
        onEvent: (one) => {
          events.push(one);
        },
        ...stands,
      })
    )
  );
  // Set before the worker is there: its own rounds would run through all the time in between.
  const clock = Layer.effectDiscard(TestClock.setTime(BEGAN)).pipe(
    Layer.provideMerge(TestClock.layer())
  );
  const runtime = ManagedRuntime.make(
    withClock ? worker.pipe(Layer.provideMerge(clock)) : worker
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await runtime.runPromise(effect);
  /** Moves the clock on, a second at a time so that what waits for one thing can go on to the next. */
  const later = async (seconds: number): Promise<void> => {
    await run(TestClock.adjust("1 second"));
    await aTurn();
    if (seconds > 1) {
      await later(seconds - 1);
    }
  };
  onTestFinished(async () => {
    isOver = true;
    over.resolve({ body: {}, status: 504 });
    const standing = withClock
      ? await runtime.runPromise(TestClock.testClockWith(Effect.succeed))
      : undefined;
    let isGone = false;
    const gone = runtime.dispose().finally(() => {
      isGone = true;
    });
    // On a clock that stands, a shutdown waits for what is still under way.
    const move = async (): Promise<void> => {
      if (standing !== undefined && !isGone) {
        await Effect.runPromise(standing.adjust("1 second"));
        await aTurn();
        await move();
      }
    };
    await Promise.all([gone, move()]);
  });
  return {
    events,
    later,
    run,
    sent,
  };
};
