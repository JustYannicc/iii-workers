// The handlers: each is one request through connect, decoded with the function's schema. A query
// value left undefined is not sent, and numbers and booleans are sent as text.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  describeOrder,
  ItemPage,
  listItems,
  ordering,
  placeOrder,
} from "./contracts.ts";
import { service } from "./service.ts";

// Refuse a page that would be cut off on the way to the caller.
const pageOf = (limit: number) =>
  ItemPage.check(
    Schema.makeFilter(
      (page) =>
        page.items.length <= limit &&
        Buffer.byteLength(JSON.stringify(page)) <= 100_000
    )
  );

export const listItemsLive = implement(
  listItems,
  ({ account, cursor, limit = 20 }) =>
    Effect.gen(function* listing() {
      const log = yield* EvlogLogger;
      const answer = yield* service
        .send({
          account,
          method: "GET",
          path: "/v1/items",
          query: { cursor, limit },
        })
        .pipe(service.as(pageOf(limit)));
      // The kit records the account and status. Add what this function learned.
      const more = answer.next_cursor !== null;
      log.set({ items: { count: answer.items.length, more } });
      return answer;
    })
);

// Spending: nothing is sent until the person has approved exactly this call, once.
export const placeOrderLive = implement(
  placeOrder,
  ({ account, item, quantity, total }) =>
    Effect.gen(function* placing() {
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

/** What the person approving an order reads: the line the contract's input is held to. */
export const describeOrderLive = implementDescription(
  describeOrder,
  ordering.line
);
