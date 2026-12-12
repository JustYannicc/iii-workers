// The handlers: each is one request through connect, decoded with the function's schema. A query
// value left undefined is not sent, and numbers and booleans are sent as text.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { describeOrder, Item, listItems, placeOrder } from "./contracts.ts";
import { service } from "./service.ts";

export const listItemsLive = implement(listItems, ({ account, limit }) =>
  Effect.gen(function* listing() {
    const log = yield* EvlogLogger;
    const answer = yield* service
      .send({ account, method: "GET", path: "/v1/items", query: { limit } })
      .pipe(service.as(Schema.Struct({ items: Schema.Array(Item) })));
    // The kit has put the account and the service's status on the wide event; add what this
    // function learned.
    log.set({ items: { count: answer.items.length } });
    return answer;
  })
);

// Spending: nothing is sent until the person has approved exactly this call, once.
export const placeOrderLive = implement(
  placeOrder,
  ({ account, item, quantity, total }) =>
    Effect.gen(function* ordering() {
      yield* requirePersonApproval(placeOrder);
      const log = yield* EvlogLogger;
      // The total the person approved goes with the order, so the service refuses a price that
      // moved since.
      const answer = yield* service
        .send({
          account,
          body: { expected_total: total, item, quantity },
          method: "POST",
          path: "/v1/orders",
        })
        .pipe(service.as(Schema.Struct({ id: Schema.String })));
      log.set({ order: { id: answer.id } });
      return answer;
    })
);

/** What the person approving an order reads: what, how many, from which account, for how much. */
export const describeOrderLive = implementDescription(
  describeOrder,
  ({ account, item, quantity, total }: typeof placeOrder.input.Type) =>
    `Order ${quantity} of item ${item} from Sample Service, ${account === undefined ? "the default account" : `account ${account}`}, for ${(total / 100).toFixed(2)}`
);
