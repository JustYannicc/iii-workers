/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The watch: the shop pushes nothing, so a cron job looks every 15 minutes (or less often, by
// the watchMinutes setting) at each watched account's orders, cart and slot watches, compares
// with what the last look saw (kept in iii's state worker), and raises an event for each change.
// A look that cannot reach the shop raises nothing and says why on its wide event; the next look
// tries again, never sooner. A change whose raise failed is not kept as seen, so the next look
// finds and raises it again.
import { DateTime, Duration, Effect, Layer, Schema } from "effect";
import {
  EvlogLogger,
  implement,
  raise as raiseEvent,
  sayOnChange,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { cartLookedAt } from "./cart.ts";
import type { Failure, Order, Slot } from "./contracts.ts";
import {
  OPEN_STATES,
  listWatches,
  Looker,
  onCartUnavailable,
  onOrderChanged,
  onSlotOpened,
  OrderState,
  SlotWatch,
  unwatchSlots,
  watchSlots,
} from "./contracts.ts";
import { given } from "./migros/wire.ts";
import { ordersOf } from "./orders.ts";
import { sweepQuotes } from "./quotes.ts";
import type { Route } from "./route.ts";
import { settings } from "./settings.ts";
import { slotsOf, today } from "./slots.ts";
import { all, load, remove, save } from "./store.ts";

const StoredWatch = Schema.Struct({
  ...SlotWatch.fields,
  type: Schema.Literal("watch"),
});

const Seen = Schema.Struct({
  orders: Schema.Record(Schema.String, OrderState),
  slots: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  unavailable: Schema.Array(Schema.String),
  // New orders whose event could not be raised: told in whatever state they are next seen.
  untold: Schema.optionalKey(Schema.Array(Schema.String)),
});
type Seen = typeof Seen.Type;

const VisitorSeen = Schema.Struct({ slots: Seen.fields.slots });

const LastLook = Schema.Struct({ at: Schema.String });

const seenKey = (account: string | undefined) => `seen:${account ?? ""}`;
// At most this many slots raised per watch per look: a person needs one, not a page of them. Each
// event says how many more there were.
const MOST_SLOTS = 5;

export const watchSlotsLive = implement(watchSlots, (input) =>
  Effect.gen(function* watching() {
    const watch = {
      ...given("account", input.account),
      ...given("address", input.address),
      days: input.days ?? 3,
      from: input.from ?? (yield* today),
      id: crypto.randomUUID(),
      ...given("zip", input.zip),
    };
    // Look once first: a watch that cannot see the slots is refused, never kept in silence.
    yield* slotsOf(watch);
    yield* save(`watch:${watch.id}`, StoredWatch, { ...watch, type: "watch" });
    const log = yield* EvlogLogger;
    log.set({ watch: { id: watch.id } });
    return watch;
  })
);

export const unwatchSlotsLive = implement(unwatchSlots, ({ watch }) =>
  Effect.gen(function* unwatching() {
    const found = yield* load(`watch:${watch}`, StoredWatch);
    yield* remove(`watch:${watch}`);
    return { ended: found !== undefined };
  })
);

const watches = all(StoredWatch).pipe(
  Effect.map((stored) => stored.map(({ type: _, ...watch }) => watch))
);

export const listWatchesLive = implement(listWatches, () =>
  watches.pipe(Effect.map((found) => ({ watches: found })))
);

/**
 * Raise an event, and whether that worked; nobody observing is fine. A failed raise never fails
 * the look: it is said on the look's wide event with the engine's code, and logged.
 */
const raise = <I, O>(spec: FunctionSpec<I, O, never>, event: I) =>
  raiseEvent(spec, event).pipe(
    Effect.as(true),
    Effect.catchTag("CallFailed", ({ code }) =>
      Effect.gen(function* notRaised() {
        (yield* EvlogLogger).set({ not_raised: { [spec.id]: code } });
        yield* Effect.logWarning(`${spec.id} was not raised (${code})`);
        return false;
      })
    )
  );

const lastDay = (watch: SlotWatch) =>
  DateTime.addDuration(
    DateTime.makeUnsafe(`${watch.from}T23:59:59Z`),
    Duration.days(watch.days - 1)
  );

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

/** What tells one slot from another: the shop's pages compare its key together with its times. */
const slotKey = ({ end, id, start }: Slot) => `${id} ${start} ${end}`;

/** A watch by postcode alone: read as a visitor, for no account. */
const isVisitors = ({ account, zip }: SlotWatch) =>
  account === undefined && zip !== undefined;

/**
 * The slots each watch looks for that the shop did not list at the last look, raised, and the watches
 * past their last day ended. Answers what to keep as told, not the ones whose raise failed.
 */
const lookAtSlots = (
  watched: readonly SlotWatch[],
  told: Seen["slots"],
  skipped: Record<string, string>,
  counts: { slotsOpened: number }
) =>
  Effect.gen(function* slotsLook() {
    const now = yield* DateTime.now;
    const seen: Record<string, readonly string[]> = {};
    for (const watch of watched) {
      if (DateTime.isGreaterThan(now, lastDay(watch))) {
        yield* remove(`watch:${watch.id}`);
        continue;
      }
      const known = told[watch.id] ?? [];
      const found = yield* part(
        `watch ${watch.id}`,
        isVisitors(watch) ? "a visitor" : watch.account,
        skipped,
        slotsOf(watch)
      );
      if (found === undefined) {
        seen[watch.id] = known;
        continue;
      }
      const opened = found.filter((each) => !known.includes(slotKey(each)));
      const more = opened.length - MOST_SLOTS;
      const raises = yield* Effect.forEach(
        opened.slice(0, MOST_SLOTS),
        (slot) =>
          raise(onSlotOpened, {
            ...given("account", watch.account),
            ...given("more", more > 0 ? more : undefined),
            slot,
            watch: watch.id,
          }).pipe(Effect.map((landed) => (landed ? [] : [slotKey(slot)]))),
        { concurrency: 1 }
      );
      const unraised = raises.flat();
      counts.slotsOpened += raises.length - unraised.length;
      // With no event out, nobody was told of the slots beyond the five either.
      const failed =
        unraised.length === raises.length ? opened.map(slotKey) : unraised;
      seen[watch.id] = found
        .map(slotKey)
        .filter((key) => !failed.includes(key));
    }
    return seen;
  });

/** What a look says on the wide event: what it raised, and the parts that failed. */
const summed = <C extends Record<string, number>>(
  counts: C,
  skipped: Record<string, string>
) => ({
  ...counts,
  ...(Object.keys(skipped).length === 0 ? {} : { skipped }),
});

// Never an account's own key: those start with `seen:`.
const VISITOR_SEEN = "seen-by-visitor";

/** One look for the watches by postcode alone: their slots, and nothing of any account. */
const lookAsVisitor = (watched: readonly SlotWatch[]) =>
  Effect.gen(function* visitorLook() {
    const before = yield* load(VISITOR_SEEN, VisitorSeen);
    const counts = { slotsOpened: 0 };
    const skipped: Record<string, string> = {};
    const slots = yield* lookAtSlots(
      watched,
      before?.slots ?? {},
      skipped,
      counts
    );
    yield* save(VISITOR_SEEN, VisitorSeen, { slots });
    return summed(counts, skipped);
  });

/** One look at one account: what changed since the last, raised as events. */
export const look = (
  account: string | undefined,
  watched: readonly SlotWatch[]
) =>
  Effect.gen(function* lookAt() {
    const before = (yield* load(seenKey(account), Seen)) ?? {
      orders: {},
      slots: {},
      unavailable: [],
    };
    const counts = { cartUnavailable: 0, ordersChanged: 0, slotsOpened: 0 };
    const skipped: Record<string, string> = {};
    const tag = account === undefined ? {} : { account };

    const orders = yield* part(
      "orders",
      account,
      skipped,
      ordersOf(account, 20)
    );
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

    const unavailable = yield* lookAtCart(
      account,
      before.unavailable,
      skipped,
      counts
    );

    const slots = yield* lookAtSlots(
      watched.filter((each) => each.account === account),
      before.slots,
      skipped,
      counts
    );

    yield* save(seenKey(account), Seen, {
      orders: seenOrders,
      slots,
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
  yield* save("last-look", LastLook, { at: DateTime.formatIso(now) });
  yield* sweepQuotes;
  const watched = yield* watches;
  // The accounts the setting names (the default one when empty), and any with a slot watch.
  const named: (string | undefined)[] =
    watchAccounts.length === 0 ? [undefined] : [...watchAccounts];
  const visitors = watched.filter(isVisitors);
  const accounts = watched.filter((each) => !isVisitors(each));
  for (const { account } of accounts) {
    if (!named.includes(account)) {
      named.push(account);
    }
  }
  // Each account has its own lane in the route, so their looks run side by side without any one
  // going faster than a person.
  yield* Effect.all(
    [
      ...named.map((account) =>
        look(account, accounts).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              log.set({ watch: { [account ?? "default"]: result } });
            })
          )
        )
      ),
      ...(visitors.length === 0
        ? []
        : [
            lookAsVisitor(visitors).pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  log.set({ visitor: result });
                })
              )
            ),
          ]),
    ],
    { concurrency: "unbounded", discard: true }
  );
});

export const onOrderChangedLive = implement(onOrderChanged, (event) =>
  Effect.succeed({ order: event.order, to: event.to })
);
export const onSlotOpenedLive = implement(onSlotOpened, (event) =>
  Effect.succeed({ slot: event.slot.id, watch: event.watch })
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
