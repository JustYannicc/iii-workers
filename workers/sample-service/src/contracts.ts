/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Sample Service account; without it the default account is used.
import { serviceContract } from "connect/service-contract";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export {
  AccountNotFound,
  ServiceRefused,
  SignInRequired,
  UnexpectedAnswer,
} from "connect/service-contract";

/**
 * Who the service is, to connect and in every account field: src/service.ts describes the rest.
 * Kept here, so the contracts (and the page that imports them) need nothing of connect that runs.
 */
export const named = { id: "sample-service", name: "Sample Service" } as const;

/** What any Sample Service function can fail with. The first two say what a person has to do. */
export const { Failure, account } = serviceContract(named);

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
