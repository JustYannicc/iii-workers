/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a contract needs from person-approval, and nothing that needs Node: a worker's
// `src/contracts.ts` imports from here (`person-approval/contract`).
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import type { AnySpec, FunctionSpec } from "iii-effect/contract";

/**
 * Why a call has no person's approval, in words for the person and the operator. A worker treats
 * every reason as refused and never branches on which one.
 *
 * - `not_through_harness`: not an agent's call through the harness, so nothing held it.
 * - `caller_unnamed`: it carries a harness session stamp but arrived without the name of the
 *   worker that made it, so it cannot be told from another worker's call; calling again usually
 *   carries the name.
 * - `arguments_unreadable`: its arguments as they arrived cannot be compared.
 * - `not_shown_in_full`: approval-gate's card cannot have shown the person all of it (a string
 *   past its clip, nesting past its depth, a value under a key it masks), or its function's
 *   line can leave names out (`askedWithTotals`), and no allow says they
 *   were shown the call whole, so it would cover what they never saw. Without the deployment's
 *   receipt key no answer can say so.
 * - `no_gate`: no approval-gate runs on this engine.
 * - `gate_without_receipts`: approval-gate runs but keeps no receipts (stock, before the change).
 * - `gate_unavailable`: approval-gate did not answer; trying again may work.
 * - `receipt_unsigned`: the gate's answer is not signed by the deployment's receipt key (or that
 *   key's file cannot be read as one), so whoever answered may not be the gate.
 * - `not_allowed`: no person allowed this call (still waiting, or let through by a rule, a grant
 *   or mode `full`, none of which leave a receipt).
 * - `allow_used`: a person allowed it, and that allow was already spent by an earlier run.
 * - `arguments_changed`: a person allowed a call of this function in this session, with other
 *   arguments.
 * - `administers_not_for_agents`: the function is marked `onBehalf: "administers"` (arbitrary code
 *   with an account's rights, a whole system's setup, who else may use it), which no single
 *   approval bounds; it is never reachable through an agent, and refuses every call for now.
 */
export const Reason = Schema.Literals([
  "not_through_harness",
  "caller_unnamed",
  "arguments_unreadable",
  "not_shown_in_full",
  "no_gate",
  "gate_without_receipts",
  "gate_unavailable",
  "receipt_unsigned",
  "not_allowed",
  "allow_used",
  "arguments_changed",
  "administers_not_for_agents",
]);
export type Reason = typeof Reason.Type;

/** The call has no person's approval for exactly these arguments. */
export class NeedsPersonApproval extends Schema.TaggedError<NeedsPersonApproval>()(
  "NeedsPersonApproval",
  { message: Schema.String, reason: Reason }
) {}

export { QuoteReason, QuoteRefused } from "./quote-contract.ts";

/** The id of the function that describes a call of `spec` for the person deciding it. */
export const describeId = (spec: { readonly id: string }) =>
  `${spec.id}::describe`;

/** The function that each describe contract tells of. */
const described = new WeakMap<Pick<AnySpec, "id">, AnySpec>();

/** Which function a contract of `describeContract` describes a call of; undefined for any other. */
export const describedBy = (contract: Pick<AnySpec, "id">) =>
  described.get(contract);

/**
 * The contract of the function approval-gate calls to describe a held call of `spec` in one
 * line ("Order 12 items from the shop, delivered Friday 18-20, USD 84.30"): what, to whom or
 * which account, how much. Export it from the worker's contracts, give `spec`
 * `approvalDescribe: describeId(spec)`, and serve `implementDescription(contract, describe)`. It
 * changes nothing.
 */
export const describeContract = <I, O, E>(spec: FunctionSpec<I, O, E>) => {
  const contract = defineFunction({
    description: `Describes a call of ${spec.id} in one line, for the person approving it. Changes nothing.`,
    id: describeId(spec),
    input: Schema.Struct({ arguments: spec.input }),
    internal: true,
    output: Schema.Struct({ summary: Schema.String }),
    readOnly: true,
  });
  described.set(contract, spec);
  return contract;
};
