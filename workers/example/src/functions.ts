// The handlers: each is one request through connect, decoded with the function's schema. A query
// value left undefined is not sent, and numbers and booleans are sent as text.
import { Schema } from "effect";
import { implement } from "iii-effect";

import { Item, listItems } from "./contracts.ts";
import { service } from "./service.ts";

export const listItemsLive = implement(listItems, ({ account, limit }) =>
  service
    .send({ account, method: "GET", path: "/v1/items", query: { limit } })
    .pipe(service.as(Schema.Struct({ items: Schema.Array(Item) })))
);
