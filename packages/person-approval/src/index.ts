// "A person approved exactly this": for a function that spends a person's money or sends
// something in their name (an order, a ticket, a message), so it runs only after the person
// allowed this very call, with these very arguments, once.
//
// It rests on iii's `approval-gate`. The function is in the gate's `always_ask`, so an agent's
// call of it waits for the person in every mode. When the person allows it, the gate keeps a
// receipt for exactly those arguments, in its own memory. `requirePersonApproval` spends that
// receipt before the handler acts, and with the deployment's receipt key takes only an answer the
// gate signed. A call the gate only holds, or lets through by a rule, a grant
// or mode `full`, has no receipt and is refused, and so is one whose arguments changed, one made a
// second time, and one that comes neither from the agent harness nor from the gate itself, which
// runs a call from outside iii's chats after the person's yes.
export { consumeReceipt } from "./receipt.ts";
export {
  describeContract,
  describeId,
  NeedsPersonApproval,
  refusedBy,
  QuoteRefused,
  QuoteReason,
  Reason,
} from "./contract.ts";
export {
  implementDescription,
  requirePersonApproval,
  shownInFull,
} from "./approval.ts";
export { approvalOf } from "./proofs/person-approved.ts";
export type {
  Approval,
  ApprovalSpec,
  ApprovedArguments,
  PersonApproved,
} from "./proofs/person-approved.ts";
export { Offer, quotes } from "./quotes.ts";
export type { QuoteStore } from "./quotes.ts";
export { NoPerson, thePerson } from "./person.ts";
export { REFUSALS, refusing } from "./refusing.ts";
export type { Refusal, RefusalNote } from "./refusing.ts";
export type { Person } from "./person.ts";
export { strayLine } from "./line-asked.ts";
export { refusalSaid } from "./refused-said.ts";
