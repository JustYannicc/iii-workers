// Browser-safe contract for the generated worker-local failure detail route.
import * as Schema from "effect/Schema";

import { defineFunction } from "./contract.ts";

export const FAILURE_DETAIL_SUFFIX = "::failure-detail";

/** Whether an id is reserved for an iii-effect generated detail route. */
export const isFailureDetailId = (id: string): boolean =>
  id.endsWith(FAILURE_DETAIL_SUFFIX);

/** A detail fetch is unavailable, expired, already read or bound to another invocation. */
export class FailureDetailUnavailable extends Schema.TaggedError<FailureDetailUnavailable>()(
  "FailureDetailUnavailable",
  {}
) {}

/** The generated internal route every worker serves for one-shot failure detail reads. */
export const failureDetail = (worker: string) =>
  defineFunction({
    // It answers the invocation the failure went to, and nobody else.
    callerBound: true,
    description: `Reads one full typed failure for the invocation that received it from ${worker}.`,
    error: FailureDetailUnavailable,
    id: `${worker}${FAILURE_DETAIL_SUFFIX}`,
    input: Schema.Struct({ reference: Schema.String }),
    internal: true,
    // This worker-local lookup only reads transient state and performs no act for the person.
    onBehalf: "nobody_else",
    observable: false,
    output: Schema.Struct({ secret: Schema.Json }),
  });
