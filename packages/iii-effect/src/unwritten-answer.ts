// A handler that succeeded and whose answer its own contract does not take. The function ran, so its
// caller has to hear that and not a crash, which reads as if nothing had happened and invites a second
// call. The words name the field and nothing of what stood there.
import type * as Schema from "effect/Schema";

import { answerPlace } from "./answer-place.ts";
import type { FunctionSpec } from "./contract.ts";

/** The code a caller gets for it. */
export const ANSWER_UNWRITTEN = "answer_unwritten";

type Answering<O> = FunctionSpec<unknown, O, unknown>;
type Raised = Schema.SchemaError | undefined;

const saidOf = <O>(spec: Answering<O>, raised: Raised, given: O): string => {
  const answer = `its answer could not be written as its contract has it${answerPlace(spec.output, raised, given)}`;
  return spec.readOnly === true
    ? `${spec.id} read what it was asked for, and ${answer}: it only reads, so it may be called again`
    : `${spec.id} ran, and ${answer}: what it was asked to do may be done, so look before calling it again`;
};

/** The worker's fault, so a defect: its record says so, in words that hold nothing of the answer. */
export class UnwrittenAnswerError extends Error {
  override readonly name = "UnwrittenAnswerError";
}

/** The error for `given`, a finished handler's answer that `spec` does not take. */
export const unwrittenAnswer = <O>(
  spec: Answering<O>,
  raised: Raised,
  given: O
) => new UnwrittenAnswerError(saidOf(spec, raised, given));
