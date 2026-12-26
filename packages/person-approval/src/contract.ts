/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a contract needs from person-approval, and nothing that needs Node: a worker's
// `src/contracts.ts` imports from here (`person-approval/contract`).
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";

import { opened, strayIn } from "./stray-said.ts";
import { refusesFor } from "./why-refused.ts";

/**
 * Why a call has no person's approval, in words for the person and the operator. A worker treats
 * every reason as refused and never branches on which one.
 *
 * - `not_through_harness`: it came neither way a call a person decided comes: through the agent
 *   harness, or from approval-gate running a call from outside iii's chats itself. So nothing held
 *   it. The name is from when there was only the first way.
 * - `caller_unnamed`: it carries a session stamp (the harness's or approval-gate's) but the
 *   engine did not say which worker made it, asked again for some seconds, so it cannot be told
 *   from another worker's call. No approval is used, and the same call can be made again.
 * - `arguments_unreadable`: its arguments as they arrived cannot be compared.
 * - `not_shown_in_full`: approval-gate's card cannot have shown the person all of it (a string
 *   past its clip, nesting past its depth, a value under a key it masks), or its function's
 *   line can leave names out (`askedWithTotals`), and no allow says they
 *   were shown the call whole, so it would cover what they never saw. Without the deployment's
 *   receipt key no answer can say so.
 * - `no_gate`: no approval-gate runs on this engine.
 * - `gate_without_receipts`: approval-gate runs but keeps no receipts (stock, before the change).
 * - `gate_unavailable`: approval-gate did not answer; trying again may work.
 * - `receipt_unsigned`: nothing shows that whoever answers for the gate is the gate: the answer is
 *   not signed by the deployment's receipt key, that key's file cannot be read as one, or the
 *   worker has no such key and the call came as one approval-gate runs itself, which needs it.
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

const issuesOf = SchemaIssue.makeFormatterStandardSchemaV1();
/**
 * What the input of a function says of a call it refuses, for the `whyNot` of its describe contract where
 * that takes more than the function does: `describeContract({ ...send, input: SendInput }, refusedBy(send))`.
 * It asks what checks the call once it is decoded, in the words of those checks. A field that was dropped on
 * the way is not among them: an input of `takesOnly` (`person-approval/line`) is told of that by itself.
 */
export const refusedBy = <I>(contract: {
  readonly input: FunctionSpec<I, unknown, unknown>["input"];
}) => {
  const taken = Schema.decodeUnknownResult(Schema.toType(contract.input));
  return (input: I) => {
    const read = taken(input);
    return Result.isFailure(read)
      ? issuesOf(read.failure.issue).issues[0]?.message
      : undefined;
  };
};

/**
 * The contract of the function approval-gate calls to describe a held call of `spec` in one
 * line ("Order 12 items from the shop, delivered Friday 18-20, USD 84.30"): what, to whom or
 * which account, how much. Export it from the worker's contracts, give `spec`
 * `approvalDescribe: describeId(spec)`, and serve `implementDescription(contract, describe)`. It
 * changes nothing. Of a call that is refused whatever the person says it also answers `refused`, and
 * where the function's input is `takesOnly` (`person-approval/line`), that is each with a field too many.
 *
 * A worker that writes its lines without `asked` (`person-approval/line`) hands over `whyNot`: what its
 * function's input is checked with too. A call that is said to be refused and is not would never reach the
 * person.
 */
export const describeContract = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  whyNot?: (input: I) => string | undefined
) => {
  const describes = defineFunction({
    description: `Describes a call of ${spec.id} in one line, for the person approving it. Changes nothing.`,
    id: describeId(spec),
    input: Schema.Struct({ arguments: opened(spec.input) }),
    internal: true,
    output: Schema.Struct({
      refused: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Why the call is refused whatever the person says, for a gate to tell the agent that made it. Left out when it is not, or when nothing can tell yet.",
        })
      ),
      summary: Schema.String,
    }),
    readOnly: true,
  });
  const { refuses } = spec;
  if (refuses !== undefined) {
    return refusesFor(describes, () => refuses);
  }
  const isCall = Schema.is(Schema.toType(spec.input));
  return refusesFor(
    describes,
    (input) =>
      strayIn(input)?.told ?? (isCall(input) ? whyNot?.(input) : undefined)
  );
};
