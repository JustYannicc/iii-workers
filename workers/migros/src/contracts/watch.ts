/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Changes worth hearing about, as events: an order's state moving, a watched slot opening, a
// product in the cart that cannot be bought online any more. The shop pushes nothing, so migros::watch::check looks
// on a schedule, no more often than a person would, and raises the events for what changed.
import { Context, Effect, Schema } from "effect";
import type { EvlogLogger } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { defineFunction } from "iii-effect/contract";

import { OrderState } from "./orders.ts";
import {
  account,
  Failure,
  Id,
  optional,
  readOnly,
  Slot,
  SlotKind,
  writes,
} from "./shapes.ts";

export const SlotWatch = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  address: Schema.optionalKey(Id),
  days: Schema.Int,
  from: Schema.String,
  id: Id,
  kind: SlotKind,
});
export type SlotWatch = typeof SlotWatch.Type;

export const watchSlots = defineFunction({
  onBehalf: "nobody_else",
  ...writes,
  description:
    "Watches for a delivery or pickup slot to open in a range of days; migros::on-slot-opened is raised when one does. Looks once before it starts, and fails without starting when it cannot. The watch ends after its last day.",
  error: Failure,
  id: "migros::slot::watch",
  input: Schema.Struct({
    account,
    address: optional(
      Id,
      "For delivery: the address id; the default unless given."
    ),
    days: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 14, minimum: 1 })),
      "How many days from `from`; 3 unless given."
    ),
    from: optional(
      Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
      "First day, YYYY-MM-DD; today unless given."
    ),
    kind: SlotKind,
  }),
  output: SlotWatch,
});

export const unwatchSlots = defineFunction({
  onBehalf: "nobody_else",
  guard: { facts: () => ({ effect: "write" as const }) },
  description: "Ends a slot watch.",
  error: Failure,
  id: "migros::slot::unwatch",
  input: Schema.Struct({ watch: Id }),
  output: Schema.Struct({ ended: Schema.Boolean }),
});

export const listWatches = defineFunction({
  ...readOnly,
  description: "Lists the slot watches running.",
  id: "migros::watch::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ watches: Schema.Array(SlotWatch) }),
});

export const onOrderChanged = defineFunction({
  description:
    "Raised when an order's state changes, such as placed to on-the-way. `from` is absent for an order seen for the first time.",
  id: "migros::on-order-changed",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    from: Schema.optionalKey(OrderState),
    order: Id,
    to: OrderState,
  }),
  output: Schema.Struct({ order: Id, to: OrderState }),
  private: true,
});

export const onSlotOpened = defineFunction({
  description: "Raised when a slot a watch looks for becomes free.",
  id: "migros::on-slot-opened",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    slot: Slot,
    watch: Id,
  }),
  output: Schema.Struct({ slot: Id, watch: Id }),
  private: true,
});

export const onCartUnavailable = defineFunction({
  description:
    "Raised when products in the cart cannot be bought online any more, for a day or for good: the shop's answer does not say which. Lists only the ones newly out. Waits for a clear answer: not raised while the shop says nothing readable about a product, or about any of them.",
  id: "migros::on-cart-unavailable",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    products: Schema.Array(
      Schema.Struct({
        id: Id,
        name: Schema.optionalKey(Schema.String).annotate({
          description: "Missing for one the shop shows no more.",
        }),
      })
    ),
  }),
  output: Schema.Struct({ products: Schema.Int }),
  private: true,
});

/** What one look found: how many events it raised of each kind, and what it could not read. */
export const CheckReport = Schema.Struct({
  cartUnavailable: Schema.Int,
  ordersChanged: Schema.Int,
  skipped: Schema.optionalKey(Schema.String),
  slotsOpened: Schema.Int,
});

/** One look at every watched account; src/watch.ts provides it. */
export class Looker extends Context.Service<
  Looker,
  { readonly check: Effect.Effect<void, never, EvlogLogger> }
>()("migros/Looker") {}

export const watchJob = schedule(
  {
    cron: "*/15 * * * *",
    description:
      "Looks at the watched accounts' orders, cart and slot watches and raises migros::on-order-changed, migros::on-slot-opened and migros::on-cart-unavailable for what changed. Runs every 15 minutes, skipping until the watchMinutes setting has passed; call it with {} to look now (still not within watchMinutes of the last look).",
    id: "migros::watch::check",
    // A look by hand is offered (its description says so) and harmless: it runs early what the
    // schedule would run anyway.
    manual: "allow",
    onBehalf: "nobody_else",
  },
  () =>
    Effect.gen(function* lookNow() {
      const looker = yield* Looker;
      yield* looker.check;
    })
);

/** The watch job's function, for callers: `{}` looks now. */
export const watchCheck = watchJob.spec;

export { Failure } from "./shapes.ts";
