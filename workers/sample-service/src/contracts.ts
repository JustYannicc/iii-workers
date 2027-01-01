/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Reads and orders take
// `account`, the name of a connected Sample Service account; without it the default account is used.
import { serviceContract } from "connect/service-contract";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { approvalLine, asked, exact, line } from "person-approval/line";
import { accountRemoved } from "removed-accounts/contract";

export {
  AccountNotFound,
  ServiceRefused,
  SignInRequired,
  UnexpectedAnswer,
} from "connect/service-contract";
export { NeedsPersonApproval } from "person-approval/contract";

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
  price: Schema.Int.annotate({ description: "What one costs, in cents." }),
});
export type Item = typeof Item.Type;

/** A missing cursor in the service's answer is unreadable. Only null ends the list. */
export const ItemPage = Schema.Struct({
  items: Schema.Array(Item),
  next_cursor: Schema.NullOr(Schema.NonEmptyString).annotate({
    description: "Pass as cursor to read on. Null means this was all.",
  }),
});

export const listItems = defineFunction({
  description: "Lists the items of one Sample Service account.",
  error: Failure,
  id: "sample-service::items::list",
  input: Schema.Struct({
    account,
    cursor: Schema.optionalKey(Schema.NonEmptyString),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        { description: "Most items to return, 20 unless given." }
      )
    ),
  }),
  output: ItemPage,
  // It changes nothing. Every function that does says in whose name (`onBehalf`), as below.
  readOnly: true,
  // What a person calls it; the description is for agents.
  title: "List the items",
});

/**
 * The input of an order, and the line the person reads: what, how many, for how much, from which
 * account. `asked` holds the two together: a call whose line has no room for all of it is refused, and
 * so is a field the function does not take. The item is `exact`, in quotes and never shortened, so
 * nothing in it can pass for the line's own words. A service that names a currency has it here too.
 */
export const ordering = asked(
  Schema.Struct({
    account,
    item: Schema.String.annotate({ description: "The item's id." }),
    quantity: Schema.Int.check(Schema.isBetween({ maximum: 99, minimum: 1 })),
    total: Schema.Int.annotate({
      description:
        "What the order costs, in cents: the item's price from sample-service::items::list times quantity. The service refuses the order if it would cost anything else.",
    }),
  }),
  ({ account: from, item, quantity, total }) =>
    approvalLine(
      line`Order ${quantity} of item ${exact(item)} from Sample Service for ${exact((total / 100).toFixed(2))} in the account's currency`,
      { account: from }
    ),
  undefined,
  "the item's id is too long for one line: let them order it on Sample Service themselves"
);

const PLACE_ORDER = "sample-service::orders::place";

/**
 * Spends the person's money (`onBehalf: "spends"`), so it runs only after the person approves
 * exactly this call in approval-gate (`person-approval`): keep it in the deployment's
 * `always_ask`. The total is an argument, so the person approves how much too, and the service
 * refuses an order that would cost anything else. Its describe function tells the person deciding
 * what the call would do, in one line: what, which account, how much.
 */
export const placeOrder = defineFunction({
  approvalDescribe: describeId({ id: PLACE_ORDER }),
  description:
    "Orders an item in one Sample Service account. It spends the person's money, so it runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: PLACE_ORDER,
  input: ordering.input,
  onBehalf: "spends",
  output: Schema.Struct({ id: Schema.String }),
  title: "Order an item",
});

/** What the person approving an order reads; approval-gate calls it. It changes nothing. */
export const describeOrder = describeContract({
  ...placeOrder,
  input: ordering.described,
});

/** `sample-service::on-item-changed`: one item created, changed or deleted. Ids only. */
export const ItemChange = Schema.Struct({
  account: Schema.String,
  at: Schema.String.annotate({ description: "When it happened (RFC 3339)." }),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: an event can come twice, so act once per event_id.",
  }),
  item_id: Schema.String,
  kind: Schema.Literals(["created", "changed", "deleted"]),
});
export type ItemChange = typeof ItemChange.Type;

// An event is a function only its worker calls (`private`) and others observe, as iii's own are.
// It carries ids and what happened; a subscriber reads the item through the worker's functions,
// so nothing from the person's account reaches every observer.
export const itemChanged = defineFunction({
  description:
    "Called by sample-service once per item created, changed or deleted. Observe it and filter on input.account and input.kind; read the item with sample-service::items::list. Only sample-service calls it.",
  id: "sample-service::on-item-changed",
  input: ItemChange,
  output: ItemChange,
  private: true,
  // An event's title says what happened.
  title: "An item changed",
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("sample-service");
