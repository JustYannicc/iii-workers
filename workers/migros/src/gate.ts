/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The one function of iii's approval-gate this worker calls, as approval-gate 0.x answers it
// (approval-gate/src/types.rs, ListPendingRequest and PendingApprovalRecord). The gate publishes
// no contract package, so the part this worker reads is written out here.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

export const PendingRecord = Schema.Struct({
  arguments_excerpt: Schema.Unknown,
  // The person's decision, stamped on the record before the gate releases the call. Stock
  // approval-gate does not stamp it yet (offered upstream, see docs/upstream.md); without it every
  // spending call is refused.
  decision: Schema.optionalKey(
    Schema.Struct({
      outcome: Schema.String,
      decided_at: Schema.optionalKey(Schema.Finite),
    })
  ),
  function_call_id: Schema.String,
  function_id: Schema.String,
  session_id: Schema.String,
});
export type PendingRecord = typeof PendingRecord.Type;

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
