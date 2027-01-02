/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Each part keeps its last observation while nobody listens or the shop cannot answer.
import { DateTime, Duration, Effect, Layer, Schema } from "effect";
import {
  EvlogLogger,
  implement,
  isObserved,
  raise as raiseEvent,
  sayOnChange,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { cartLookedAt } from "./cart.ts";
import type { Failure, Order } from "./contracts.ts";
import {
  OPEN_STATES,
  Looker,
  onCartUnavailable,
  onOrderChanged,
  OrderState,
} from "./contracts.ts";
import { given } from "./migros/wire.ts";
import { ordersOf } from "./orders.ts";
import { sweepQuotes } from "./quotes.ts";
import type { Route } from "./route.ts";
import { settings } from "./settings.ts";
import { load, save } from "./store.ts";

const Seen = Schema.Struct({
  orders: Schema.Record(Schema.String, OrderState),
  unavailable: Schema.Array(Schema.String),
  // New orders whose event could not be raised: told in whatever state they are next seen.
  untold: Schema.optionalKey(Schema.Array(Schema.String)),
});
type Seen = typeof Seen.Type;

const LastLook = Schema.Struct({ at: Schema.String });

const seenKey = (account: string | undefined) => `seen:${account ?? ""}`;

/**
 * Check again after the request. An observer can leave while the shop answers.
 * A failed raise leaves the change for the next look and logs the engine's code.
 */
const raise = <I, O>(spec: FunctionSpec<I, O, never>, event: I) =>
  Effect.gen(function* tellIfObserved() {
    if (!(yield* isObserved(spec))) {
      return false;
    }
    return yield* raiseEvent(spec, event).pipe(
      Effect.as(true),
      Effect.catchTag("CallFailed", ({ code }) =>
        Effect.gen(function* notRaised() {
          (yield* EvlogLogger).set({ not_raised: { [spec.id]: code } });
          yield* Effect.logWarning(`${spec.id} was not raised (${code})`);
          return false;
        })
      )
    );
  });

/** Note which part of a look failed, by its failure's name, and go on without it. */
const skip =
  (skipped: Record<string, string>, name: string) => (failure: Failure) => {
    skipped[name] = failure._tag;
    return Effect.succeed(undefined);
  };

/**
 * Run one part of a look; its failure is noted and the rest goes on. A part that fails keeps what
 * the last look saw for it, so nothing is raised twice and nothing is lost. The look itself then
 * succeeds, so the log says by the failure's name when a part starts to fail and when it is over.
 */
const part = <A, R>(
  name: string,
  whose: string | undefined,
  skipped: Record<string, string>,
  effect: Effect.Effect<A, Failure, R>
) =>
  effect.pipe(
    Effect.map((value): A | undefined => value),
    Effect.catch(skip(skipped, name)),
    Effect.tap(() =>
      sayOnChange(
        `looking at ${name} of ${whose ?? "the default account"}`,
        skipped[name]
      )
    )
  );

/**
 * The cart: raise once for products that cannot be bought online since the last look. Answers what to
 * keep as told: not the new ones when that raise failed.
 */
const lookAtCart = (
  account: string | undefined,
  wasOut: readonly string[],
  skipped: Record<string, string>,
  counts: { cartUnavailable: number }
) =>
  Effect.gen(function* cartLook() {
    const tag = account === undefined ? {} : { account };
    const looked = yield* part("cart", account, skipped, cartLookedAt(account));
    if (looked === undefined) {
      return wasOut;
    }
    const { cart, sure } = looked;
    const names = new Map(
      cart.lines.map(({ product }) => [product.id, product.name])
    );
    // One without a readable card is told, and kept as told, only when it is surely gone.
    const out = cart.unavailable.filter(
      (id) => sure || names.has(id) || wasOut.includes(id)
    );
    const newlyOut = out.filter((id) => !wasOut.includes(id));
    if (newlyOut.length > 0) {
      const landed = yield* raise(onCartUnavailable, {
        ...tag,
        products: newlyOut.map((id) => ({
          id,
          ...given("name", names.get(id)),
        })),
      });
      if (!landed) {
        return wasOut.filter((id) => out.includes(id));
      }
      counts.cartUnavailable = newlyOut.length;
    }
    return out;
  });

/** Whether an order not seen before is told: an open one, or one whose event failed when it was. */
const isNew = ({ id, state }: Pick<Order, "id" | "state">, before: Seen) =>
  OPEN_STATES.has(state) || before.untold?.includes(id) === true;

/** What a look says on the wide event: what it raised, and the parts that failed. */
const summed = <C extends Record<string, number>>(
  counts: C,
  skipped: Record<string, string>
) => ({
  ...counts,
  ...(Object.keys(skipped).length === 0 ? {} : { skipped }),
});

/** One look at one account: what changed since the last, raised as events. */
const look = (account: string | undefined) =>
  Effect.gen(function* lookAt() {
    const before = (yield* load(seenKey(account), Seen)) ?? {
      orders: {},
      unavailable: [],
    };
    const counts = { cartUnavailable: 0, ordersChanged: 0 };
    const skipped: Record<string, string> = {};
    const tag = account === undefined ? {} : { account };

    const orders = (yield* isObserved(onOrderChanged))
      ? yield* part("orders", account, skipped, ordersOf(account, 20))
      : undefined;
    const seenOrders: Record<string, OrderState> =
      orders === undefined ? { ...before.orders } : {};
    const untold = orders === undefined ? [...(before.untold ?? [])] : [];
    for (const order of orders ?? []) {
      const from = before.orders[order.id];
      const fresh = from === undefined && isNew(order, before);
      if (fresh || (from !== undefined && from !== order.state)) {
        const landed = yield* raise(onOrderChanged, {
          ...tag,
          ...(from === undefined ? {} : { from }),
          order: order.id,
          to: order.state,
        });
        if (!landed) {
          if (from === undefined) {
            untold.push(order.id);
          } else {
            seenOrders[order.id] = from;
          }
          continue;
        }
        counts.ordersChanged += 1;
      }
      seenOrders[order.id] = order.state;
    }

    const unavailable = (yield* isObserved(onCartUnavailable))
      ? yield* lookAtCart(account, before.unavailable, skipped, counts)
      : before.unavailable;

    yield* save(seenKey(account), Seen, {
      orders: seenOrders,
      unavailable,
      untold,
    });
    return summed(counts, skipped);
  });

// The schedule ticks every 15 minutes and a tick can come a little early; a look this close to
// due counts as due, so the default setting looks every 15 minutes rather than every 30.
const EARLY = Duration.minutes(1);

/** Every watched account, unless the watch is off or the last look was too recent. */
export const checkAll = Effect.gen(function* checking() {
  const log = yield* EvlogLogger;
  const { watch, watchAccounts, watchMinutes } = yield* settings.get;
  if (!watch) {
    log.set({ watch: { skipped: "the watch setting is off" } });
    return;
  }
  const now = yield* DateTime.now;
  const last = yield* load("last-look", LastLook);
  const due =
    last === undefined
      ? now
      : DateTime.subtractDuration(
          DateTime.addDuration(
            DateTime.makeUnsafe(last.at),
            Duration.minutes(watchMinutes)
          ),
          EARLY
        );
  if (DateTime.isLessThan(now, due)) {
    log.set({ watch: { skipped: "looked less than watchMinutes ago" } });
    return;
  }
  yield* sweepQuotes;
  if (
    !(yield* isObserved(onOrderChanged)) &&
    !(yield* isObserved(onCartUnavailable))
  ) {
    log.set({ watch: { skipped: "no observers" } });
    return;
  }
  yield* save("last-look", LastLook, { at: DateTime.formatIso(now) });
  yield* Effect.forEach(
    watchAccounts.length === 0 ? [undefined] : watchAccounts,
    (account) =>
      look(account).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            log.set({ watch: { [account ?? "default"]: result } });
          })
        )
      ),
    { concurrency: "unbounded", discard: true }
  );
});

export const onOrderChangedLive = implement(onOrderChanged, (event) =>
  Effect.succeed({ order: event.order, to: event.to })
);
export const onCartUnavailableLive = implement(onCartUnavailable, (event) =>
  Effect.succeed({ products: event.products.length })
);

export const lookerLive = Layer.effect(
  Looker,
  Effect.gen(function* looker() {
    const context = yield* Effect.context<
      Route | IIIWorker | Layer.Success<typeof settings.layer>
    >();
    return { check: checkAll.pipe(Effect.provide(context)) };
  })
);
