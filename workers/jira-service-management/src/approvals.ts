// A request's approvals: who may answer, and the answer.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { answerApproval, answerApprovalAsked } from "./contracts/asked.ts";
import { listApprovals } from "./contracts/requests.ts";
import { service } from "./service.ts";
import { nextOf, pageOfItems } from "./shapes.ts";
import { below, pageOf, siteOf } from "./site.ts";

const RawApproval = Schema.Struct({
  canAnswerApproval: Schema.optionalKey(Schema.Boolean),
  finalDecision: Schema.optionalKey(Schema.String),
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
});
const approvalOf = (raw: typeof RawApproval.Type) => ({
  can_answer: raw.canAnswerApproval ?? false,
  decision: raw.finalDecision ?? null,
  id: raw.id,
  name: raw.name ?? raw.id,
});

export const listApprovalsLive = implement(listApprovals, (input) =>
  Effect.gen(function* listApprovalsHandler() {
    const at = yield* siteOf(input, { request: input.key });
    const page = yield* at
      .send({
        method: "GET",
        ...below(at.request(input.key), "/approval"),
        query: { limit: yield* pageOf(input.limit), start: input.start },
      })
      .pipe(service.as(pageOfItems(RawApproval)));
    return {
      approvals: page.values.map(approvalOf),
      next_start: nextOf(page),
    };
  })
);

export const answerApprovalLive = implement(answerApproval, (input) =>
  Effect.gen(function* answerApprovalHandler() {
    yield* requirePersonApproval(answerApproval);
    const at = yield* siteOf(input, {
      approval: input.approval_id,
      request: input.key,
    });
    yield* answerApprovalAsked.heldTo(input, at);
    const answered = yield* at
      .send({
        body: { decision: input.decision },
        method: "POST",
        ...below(at.request(input.key), "/approval/{approval_id}", {
          approval_id: input.approval_id,
        }),
      })
      .pipe(service.as(RawApproval));
    return approvalOf(answered);
  })
);
