/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Whether a person allowed exactly this purchase. Buying runs only when iii's approval-gate's own
// record of this very call, in this agent's turn, carries a person's "allow" for this quote and
// total. A call the gate merely holds (the person has not decided), one it never held (a standing
// "always allow" grant, an allow rule, a session in full mode) and one made outside an agent's turn
// are all refused. Stock approval-gate keeps no decision on its records, so today every purchase
// is refused here.
import { Effect, Option, Schema } from "effect";
import { call, CurrentInvocation, defineFunction } from "iii-effect";

import { NotThroughApproval } from "./contracts.ts";
import type { Quote } from "./contracts.ts";

/** The one function of approval-gate read here, as its records look (approval-gate/src/types.rs). */
const PendingRecord = Schema.Struct({
  arguments_excerpt: Schema.Unknown,
  // A person's decision on the record. Stock approval-gate does not keep one yet.
  decision: Schema.optionalKey(Schema.Struct({ outcome: Schema.String })),
  function_id: Schema.String,
  session_id: Schema.String,
});
type PendingRecord = typeof PendingRecord.Type;

export const listPending = defineFunction({
  description:
    "approval-gate's inbox: the calls it holds for a person, with their redacted arguments.",
  id: "approval::list-pending",
  input: Schema.Struct({
    limit: Schema.optionalKey(Schema.Int),
    session_id: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({ pending: Schema.Array(PendingRecord) }),
});

/** The agent's turn the call came from: the harness names its session on every call it makes. */
const sessionOfCall = Effect.gen(function* sessionOf() {
  const metadata: unknown = (yield* CurrentInvocation)?.metadata;
  const session: unknown =
    typeof metadata === "object" && metadata !== null
      ? Object.entries(metadata).find(
          ([key]) => key === "__harness_session"
        )?.[1]
      : undefined;
  return typeof session === "string" && session !== "" ? session : undefined;
});

const Asked = Schema.Struct({
  quote: Schema.String,
  total: Schema.Struct({ amount: Schema.Finite, currency: Schema.String }),
});

/** A person allowed this very call: this function, quote and total, in this session. */
const allowed = (
  record: PendingRecord,
  session: string,
  functionId: string,
  quote: Pick<Quote, "quote" | "total">
) => {
  const asked = Schema.decodeUnknownOption(Asked)(record.arguments_excerpt);
  return (
    record.session_id === session &&
    record.function_id === functionId &&
    record.decision?.outcome === "allow" &&
    Option.isSome(asked) &&
    asked.value.quote === quote.quote &&
    asked.value.total.amount === quote.total.amount &&
    asked.value.total.currency === quote.total.currency
  );
};

/** Refuse unless approval-gate's record says a person allowed this very purchase. */
export const approvedByPerson = (
  functionId: string,
  quote: Pick<Quote, "quote" | "total">
) =>
  Effect.gen(function* approved() {
    const refused = new NotThroughApproval({ quote: quote.quote });
    const session = yield* sessionOfCall;
    if (session === undefined) {
      return yield* refused;
    }
    // The gate not answering is a refusal too: nothing asked the person.
    const { pending } = yield* call(listPending, {
      limit: 500,
      session_id: session,
    }).pipe(Effect.mapError(() => refused));
    if (
      !pending.some((record) => allowed(record, session, functionId, quote))
    ) {
      return yield* refused;
    }
    // The session that allowed it, for the purchase's wide event.
    return session;
  });
