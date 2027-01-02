/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Changes worth hearing about, as events: an order's state moving, a watched slot opening, a
// product in the cart that cannot be bought online any more. The shop pushes nothing, so migros::watch::check looks
// on a schedule, no more often than a person would, and raises the events for what changed.
import { Context, Effect, Schema } from "effect";
import type { EvlogLogger } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { OrderState } from "./orders.ts";
import {
  account,
  Day,
  Failure,
  Id,
  onePlace,
  optional,
  readOnly,
  Slot,
  SlotId,
  writes,
  Zip,
} from "./shapes.ts";

export const SlotWatch = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  address: Schema.optionalKey(Id),
  days: Schema.Int,
  from: Schema.String,
  id: Id,
  zip: Schema.optionalKey(Zip),
});
export type SlotWatch = typeof SlotWatch.Type;

export const watchSlots = defineFunction({
  title: "Watch for a free delivery slot",
  onBehalf: "nobody_else",
  ...writes,
  description:
    "Watches for a delivery slot to open in a range of days, for an address or for a postcode; migros::on-slot-opened is raised for a slot the shop did not list at the last look, those it lists already included at the first. At most 5 are raised a watch at a look, each saying how many more there were. Reads the slots once before it starts, and fails without starting when it cannot. The watch ends after its last day.",
  error: Failure,
  id: "migros::slot::watch",
  input: takesOnly(
    Schema.Struct({
      account,
      address: optional(
        Id,
        "The address id, from migros::address::list; the default unless given."
      ),
      days: optional(
        Schema.Int.check(Schema.isBetween({ maximum: 14, minimum: 1 })),
        "How many days from `from`; 3 unless given."
      ),
      from: optional(Day, "First day, YYYY-MM-DD; today unless given."),
      zip: optional(
        Zip,
        "A postcode, in place of an address. Without `account` it is asked as any visitor."
      ),
    })
  ).check(onePlace),
  output: SlotWatch,
});

export const unwatchSlots = defineFunction({
  title: "Stop watching for a slot",
  onBehalf: "nobody_else",
  guard: { facts: () => ({ effect: "write" as const }) },
  description: "Ends a slot watch.",
  error: Failure,
  id: "migros::slot::unwatch",
  input: takesOnly(Schema.Struct({ watch: Id })),
  output: Schema.Struct({ ended: Schema.Boolean }),
});

export const listWatches = defineFunction({
  title: "List the slots being watched",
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
  description:
    "Raised when the shop lists a slot a watch looks for that it did not list at the last look: at most 5 a watch at a look, `more` saying how many there were beyond them.",
  id: "migros::on-slot-opened",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    more: optional(
      Schema.Int,
      "How many further slots the same look found that get no event of their own: migros::slot::list has them, asked for the place and days migros::watch::list gives for this watch."
    ),
    slot: Slot,
    watch: Id,
  }),
  output: Schema.Struct({ slot: SlotId, watch: Id }),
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
