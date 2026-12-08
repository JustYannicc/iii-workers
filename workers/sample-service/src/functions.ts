// The handlers: each is one request through connect, decoded with the function's schema. A query
// value left undefined is not sent, and numbers and booleans are sent as text.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { Item, listItems } from "./contracts.ts";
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
