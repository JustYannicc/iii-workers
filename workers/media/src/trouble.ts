import { Data } from "effect";

import type { Reason } from "./contracts.ts";

/** Why a step, or a whole job, did not work. Becomes `MediaFailed` at the function's edge. */
export class Trouble extends Data.TaggedError("Trouble")<{
  readonly reason: Reason;
  readonly message: string;
}> {}
