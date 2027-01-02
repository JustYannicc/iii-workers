// The scheduled order and cart checks. Each slot watch has its own observer.
import { Context, Effect, Schema } from "effect";
import type { EvlogLogger } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

import { OrderState } from "./orders.ts";
import { Id } from "./shapes.ts";

export const onAccountRemoved = accountRemoved("migros");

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

/** One look at every watched account; src/watch.ts provides it. */
export class Looker extends Context.Service<
  Looker,
  { readonly check: Effect.Effect<void, never, EvlogLogger> }
>()("migros/Looker") {}

export const watchJob = schedule(
  {
    cron: "*/15 * * * *",
    description:
      "Checks orders while migros::on-order-changed is observed and carts while migros::on-cart-unavailable is observed. Runs every 15 minutes or on demand, at most once per watchMinutes.",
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
