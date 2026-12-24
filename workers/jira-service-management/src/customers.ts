// A site's customers: an account made for an address, and people let into a desk. The wide event has
// the desk and how many, never an address or a name.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  addCustomers,
  addCustomersAsked,
  createCustomer,
  createCustomerAsked,
} from "./contracts/asked.ts";
import { service } from "./service.ts";
import { LOG, siteOf } from "./site.ts";

export const createCustomerLive = implement(createCustomer, (input) =>
  Effect.gen(function* createCustomerHandler() {
    yield* requirePersonApproval(createCustomer);
    const at = yield* siteOf(input);
    yield* createCustomerAsked.heldTo(input, at);
    const { accountId } = yield* at
      .send({
        body: { displayName: input.display_name, email: input.email },
        method: "POST",
        path: `${at.api}/customer`,
      })
      .pipe(service.as(Schema.Struct({ accountId: Schema.String })));
    return { account_id: accountId };
  })
);

export const addCustomersLive = implement(addCustomers, (input) =>
  Effect.gen(function* addCustomersHandler() {
    yield* requirePersonApproval(addCustomers);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { service_desk: input.service_desk_id });
    log.set({ [LOG]: { customers: input.account_ids.length } });
    yield* addCustomersAsked.heldTo(input, at);
    yield* at.send({
      body: { accountIds: input.account_ids },
      method: "POST",
      params: { desk: input.service_desk_id },
      path: `${at.api}/servicedesk/{desk}/customer`,
    });
    return { done: true };
  })
);
