import { Schema } from "effect";

import { Failure } from "../contracts.ts";

/** The run ended before the export was read through. */
export class RunFailed extends Schema.TaggedError<RunFailed>()("RunFailed", {
  /** What a person reads in the progress. */
  reason: Schema.String,
  /** What the progress and the wide event say: a code, never a value. */
  cause: Failure,
}) {}
