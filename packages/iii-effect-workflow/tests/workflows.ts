// The workflows the tests run. Each piece of code counts its runs with `bump`, so a test can
// tell a replay that read a recorded result from one that ran the code again.
import { Effect, Schema } from "effect";
import {
  Activity,
  DurableClock,
  DurableDeferred,
  Workflow,
} from "effect/workflow";

import { bump } from "./harness.ts";

export const Approval = DurableDeferred.make("approval", {
  success: Schema.String,
});

const Id = { id: Schema.String };

export const Order = Workflow.make("Order", {
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
});

const charge = Activity.make({
  execute: bump("charge").pipe(Effect.as(42)),
  name: "charge",
  success: Schema.Int,
});

/** Charge, sleep durably, wait for an approval. */
export const OrderLive = Order.toLayer(({ id }) =>
  Effect.gen(function* order() {
    yield* bump("order body");
    const charged = yield* charge;
    yield* DurableClock.sleep({ duration: "50 millis", name: "cool-off" });
    const approver = yield* DurableDeferred.await(Approval);
    return `${id}: charged ${charged}, approved by ${approver}`;
  })
);

export const Booking = Workflow.make("Booking", {
  idempotencyKey: ({ id }) => id,
  payload: Id,
});

/** Reserve with a compensation, then wait for an approval that never comes. */
export const BookingLive = Booking.toLayer(() =>
  Effect.gen(function* booking() {
    yield* Activity.make({ execute: bump("reserve"), name: "reserve" }).pipe(
      Booking.withCompensation(() => bump("compensate reserve"))
    );
    yield* DurableDeferred.await(Approval);
  })
);

export const Child = Workflow.make("Child", {
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
});
export const ChildLive = Child.toLayer(() => DurableDeferred.await(Approval));

export const Parent = Workflow.make("Parent", {
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
});
export const ParentLive = Parent.toLayer(({ id }) =>
  Child.execute({ id: `child-of-${id}` }).pipe(
    Effect.map((fromChild) => `parent got "${fromChild}"`)
  )
);

/** What the next `slow` does: block forever (the process is about to die) or finish. */
export const slowMode = {
  block: false,
  started: Promise.withResolvers<undefined>(),
};

export const Crash = Workflow.make("Crash", {
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
});
export const CrashLive = Crash.toLayer(() =>
  Effect.gen(function* crash() {
    yield* Activity.make({ execute: bump("prepare"), name: "prepare" });
    yield* Activity.make({
      execute: Effect.gen(function* slow() {
        yield* bump("slow");
        slowMode.started.resolve(undefined);
        if (slowMode.block) {
          return yield* Effect.never;
        }
      }),
      name: "slow",
    });
    return "done";
  })
);

/** Sleep durably (`nap` milliseconds, 200 by default), then do one thing. */
export const Sleeper = Workflow.make("Sleeper", {
  idempotencyKey: ({ id }) => id,
  payload: { ...Id, nap: Schema.optionalKey(Schema.Int) },
});
export const SleeperLive = Sleeper.toLayer(({ nap }) =>
  Effect.gen(function* sleeper() {
    yield* DurableClock.sleep({ duration: nap ?? 200, name: "nap" });
    yield* Activity.make({ execute: bump("after nap"), name: "after nap" });
  })
);
