// Browser-safe contract for the generated worker-local failure detail route.
import * as Schema from "effect/Schema";

import { defineFunction } from "./contract.ts";

/** A detail fetch is unavailable, expired, already read or bound to another invocation. */
export class FailureDetailUnavailable extends Schema.TaggedError<FailureDetailUnavailable>()(
  "FailureDetailUnavailable",
  {}
) {}

/** The generated internal route every worker serves for one-shot failure detail reads. */
export const failureDetail = (worker: string) =>
  defineFunction({
    description: `Reads one full typed failure for the invocation that received it from ${worker}.`,
    error: FailureDetailUnavailable,
    id: `${worker}::failure-detail`,
    input: Schema.Struct({ reference: Schema.String }),
    internal: true,
    observable: false,
    output: Schema.Struct({ secret: Schema.Json }),
    readOnly: true,
  });
