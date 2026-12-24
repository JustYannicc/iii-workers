// The one machine's loop, on a clock that only the test moves: when it asks for a machine, and when not.
import assert from "node:assert/strict";

import { Effect, Layer, Redacted, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import type { Queue } from "../src/actions.ts";
import { Board, boardOf, change, shown } from "../src/board.ts";
import { machineLoop } from "../src/machine.ts";
import { NoRegistration, Refusal, Registrations } from "../src/registration.ts";
import { settings } from "../src/settings.ts";
import { Machines } from "../src/vm.ts";
import type { Ended } from "../src/vm.ts";

const ONE = "Ada/jobs";
const OTHER = "Ada/other";
const LATER = { how: "later", why: "too little memory" } as const;
const JIT = Redacted.make("jit");

type Seen = Effect.Success<Queue["seenByAnybody"]>;

/** GitHub's queue as the loop uses it. */
const queueOf = (seen: Seen): Queue => ({
  counts: { running: 0, waiting: 1 },
  news: () => Effect.never,
  oneJob: () => Effect.succeed({ jit: JIT, runner: 1 }),
  remove: () => Effect.void,
  seenByAnybody: Effect.succeed(seen),
});

/** Runs the loop with a job waiting at `ONE`. `ran` holds the seconds at which a machine was asked for. */
const during = async <A, E>(
  options: {
    readonly refusal?: NoRegistration["reason"];
    readonly run?: () => Ended;
    readonly seen?: Seen;
  },
  then: (ran: readonly number[]) => Effect.Effect<A, E, Board>
) => {
  const ran: number[] = [];
  const refused =
    options.refusal === undefined
      ? Effect.succeed(Redacted.make("registration"))
      : Effect.fail(new NoRegistration({ reason: options.refusal }));
  const machines = Layer.succeed(Machines, {
    run: () =>
      Effect.clockWith((clock) =>
        Effect.sync(() => {
          ran.push(clock.currentTimeMillisUnsafe() / 1000);
          return (options.run ?? (() => LATER))();
        })
      ),
  });
  const registrations = Layer.succeed(Registrations, {
    ask: () => refused,
    askAnew: () => refused,
    forget: () => Effect.void,
  });
  await Effect.runPromise(
    Effect.gen(function* running() {
      yield* change(ONE, () => ({
        queue: queueOf(options.seen ?? "no"),
        waiting: 1,
      }));
      yield* Effect.forkScoped(machineLoop);
      yield* then(ran);
    }).pipe(
      Effect.scoped,
      Effect.provide([
        boardOf({ label: "iii", repositories: [ONE, OTHER] }),
        machines,
        registrations,
        settings.of({ take_jobs: true }).pipe(Layer.provide(testLayer({}))),
        TestClock.layer(),
      ])
    )
  );
};

/** Lets time go by. The last seconds one by one, as the loop looks at the clock. */
const pass = Effect.fnUntraced(function* pass(seconds: number) {
  yield* TestClock.adjust(`${seconds - 3} seconds`);
  yield* TestClock.adjust("1 second");
  yield* TestClock.adjust("1 second");
  yield* TestClock.adjust("1 second");
});

const rows = Effect.gen(function* rows() {
  const { state } = yield* Board;
  return shown(yield* SubscriptionRef.get(state), true, 0);
});

test("no machine without a word that the repository is private, whatever keeps connect from giving it", async () => {
  for (const refusal of [...Refusal.literals, "no-answer"] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await during({ refusal, seen: "unknown" }, (ran) =>
      Effect.gen(function* waiting() {
        yield* pass(40);
        assert.deepEqual(ran, [], refusal);
        const [row] = yield* rows;
        assert.equal(row?.state, "held");
      })
    );
  }
});

test("a machine that can't start yet is asked for less and less often, and everybody hears why", async () => {
  await during({}, (ran) =>
    Effect.gen(function* waiting() {
      yield* pass(4);
      assert.equal(ran.length, 1);
      for (const pause of [30, 60, 120, 240, 300, 300]) {
        const [last = 0] = ran.slice(-1);
        const before: number = ran.length;
        yield* pass(pause + 2);
        assert.equal(ran.length, before + 1);
        const gap = (ran.at(-1) ?? 0) - last;
        assert.ok(gap >= pause && gap < pause + 20, `${gap} s, not ${pause}`);
      }
      yield* change(OTHER, () => ({ queue: queueOf("no"), waiting: 1 }));
      const [, other] = yield* rows;
      assert.deepEqual([other?.state, other?.why], ["held", LATER.why]);
    })
  );
});

test("a machine that failed, or a listener that did, leaves no longer pause behind", async () => {
  const answers: Ended[] = [LATER, LATER, { how: "failed" }];
  await during({ run: () => answers.shift() ?? LATER }, (ran) =>
    Effect.gen(function* waiting() {
      const { state } = yield* Board;
      const pause = SubscriptionRef.get(state).pipe(
        Effect.map(({ machinePause }) => machinePause / 1000)
      );
      yield* pass(4);
      yield* pass(32);
      assert.equal(yield* pause, 120);
      yield* pass(62);
      assert.equal(ran.length, 3);
      assert.equal(yield* pause, 30);
      yield* pass(32);
      assert.equal(yield* pause, 60);
      yield* change(ONE, () => ({ failing: "GitHub is away", queue: null }));
      assert.equal(yield* pause, 30);
    })
  );
});

test("the pause starts over once a machine started, and once no job waits any more", async () => {
  const answers: Ended[] = [LATER, LATER, { how: "ran" }];
  await during({ run: () => answers.shift() ?? LATER }, (ran) =>
    Effect.gen(function* waiting() {
      yield* pass(4);
      yield* pass(32);
      yield* pass(62);
      assert.equal(ran.length, 3);
      const { state } = yield* Board;
      const pause = SubscriptionRef.get(state).pipe(
        Effect.map(({ machinePause }) => machinePause / 1000)
      );
      assert.equal(yield* pause, 30);
      yield* pass(125);
      yield* pass(32);
      assert.equal(ran.length, 5);
      assert.equal(yield* pause, 120);
      yield* change(ONE, () => ({ waiting: 0 }));
      assert.equal(yield* pause, 30);
      const before: number = ran.length;
      yield* change(ONE, () => ({ waiting: 1 }));
      yield* pass(4);
      assert.equal(ran.length, before + 1);
    })
  );
});
