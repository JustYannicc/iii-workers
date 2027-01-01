// A write that spends the person's money goes to the shop only as the request they approved. It is
// built with web-sessions' approvedJson from the approval's proof and the function's own
// arguments, and sent as exactly that: each place in the body the person approved (the total and
// its currency, the slot, the address, the items) is bound to the argument it came from. A body
// that holds anything else there is refused before anything is sent, and web-sessions sends only
// the request the approval was built for. Reads and the person's own writes go through the Route
// (src/route.ts); a spend never does, so the check that holds this can see it.
import { Effect } from "effect";
import type { Schema } from "effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";
import type { ApprovedJson } from "web-sessions/site";

import type { Currency } from "../contracts.ts";
import { answered, decodeWrite, noteRoute } from "./client.ts";
import type { Missing } from "./client.ts";
import type { SpendWrite } from "./routes.ts";
import { originOf, site } from "./site.ts";
import { afterWrite } from "./web-sessions.ts";

type Fields = Readonly<Record<string, Schema.Json>>;

/**
 * A spend's request. The body carries the total as `expectedTotal: { amount: "<centimes>",
 * currency }` and `bound`, each bound to what the person approved; `unbound` goes in the body as
 * it is (the cart's id, which the quote kept, not the person).
 */
export const approvedRequest = (
  write: SpendWrite,
  spend: {
    readonly account: string;
    readonly total: number;
    readonly currency: Currency;
    readonly bound?: Fields;
    readonly unbound?: Fields;
  }
): ApprovedJson => {
  const bound = spend.bound ?? {};
  const expectedTotal = {
    amount: String(spend.total),
    currency: spend.currency,
  };
  const request: ApprovedJson = {
    account: spend.account,
    binds: {
      ...Object.fromEntries(
        Object.entries(bound).map(([key, value]) => [`/${key}`, value])
      ),
      "/expectedTotal/amount": expectedTotal.amount,
      "/expectedTotal/currency": expectedTotal.currency,
    },
    body: { ...spend.unbound, ...bound, expectedTotal },
    method: write.method,
    path: write.path,
    terms: {
      total: {
        amount: "/expectedTotal/amount",
        currency: "/expectedTotal/currency",
      },
    },
  };
  // With a stand-in, the call names it: web-sessions refuses it rather than send it elsewhere.
  const origin = originOf(undefined);
  return origin === undefined ? request : { ...request, origin };
};

/** A spend is checked in the orders, even if the answer was lost after placing. */
export const sendApproved = (
  proof: PersonApproved<ApprovalSpec>,
  request: ApprovedJson
) =>
  site.approvedJson(proof, request).pipe(
    Effect.flatMap((intent) => site.json(intent)),
    Effect.tap(({ status }) => noteRoute(request, status, { approved: true })),
    afterWrite(request, "migros::order::list")
  );

/** All three order changes expect the changed order back. */
export const askApproved = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  proof: PersonApproved<ApprovalSpec>,
  request: ApprovedJson,
  schema: S,
  missing?: Missing
) =>
  sendApproved(proof, request).pipe(
    Effect.flatMap(answered(missing)),
    Effect.flatMap(decodeWrite(schema, "migros::order::list"))
  );
