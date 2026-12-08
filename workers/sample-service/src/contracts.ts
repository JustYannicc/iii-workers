/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Sample Service account; without it the default account is used.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Sample Service function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

/** One item, with the fields this worker stands behind. Others in the answer are dropped. */
export const Item = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});
export type Item = typeof Item.Type;

export const listItems = defineFunction({
  description: "Lists the items of one Sample Service account.",
  error: Failure,
  id: "sample-service::items::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        { description: "Most items to return, 20 unless given." }
      )
    ),
  }),
  output: Schema.Struct({ items: Schema.Array(Item) }),
});
