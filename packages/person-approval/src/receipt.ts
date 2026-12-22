// approval-gate's function this package calls, kept out of `person-approval/contract`: a worker's
// page imports its contracts, and holds no other worker's function ids.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

/** approval-gate's receipt for a person's allow, spent once (iii-hq/workers, approval-gate). */
export const consumeReceipt = defineFunction({
  description:
    "Spends the receipt approval-gate keeps when a person allows a held call: approved once, for exactly these arguments.",
  id: "approval::receipt::consume",
  input: Schema.Struct({
    arguments: Schema.Json,
    function_id: Schema.String,
    namespace: Schema.optionalKey(Schema.String),
    /** A fresh random value per consume, which a signed answer repeats. */
    nonce: Schema.optionalKey(Schema.String),
    session_id: Schema.String,
    /** Only a signed answer is taken: a gate that cannot sign refuses as `unsigned`, keeping the receipt. */
    signed_only: Schema.optionalKey(Schema.Boolean),
    /** Only an allow by someone shown the arguments whole is taken; another refuses, keeping it. */
    shown_whole: Schema.optionalKey(Schema.Literal(true)),
  }),
  output: Schema.Struct({
    approved: Schema.Boolean,
    /** When the gate spent the receipt; part of what it signs. */
    consumed_at: Schema.optionalKey(Schema.Int),
    decided_at: Schema.optionalKey(Schema.Int),
    refused: Schema.optionalKey(
      Schema.Literals([
        "no_allow",
        "used",
        "arguments_changed",
        "unsigned",
        "not_shown_whole",
      ])
    ),
    /** True on an approved answer to a consume that asked it; part of what the gate signs then. */
    shown_whole: Schema.optionalKey(Schema.Boolean),
    /** Standard base64 of the gate's Ed25519 signature over the approved answer. */
    signature: Schema.optionalKey(Schema.String),
  }),
});
