import { Data } from "effect";

import type { Reason } from "./contracts.ts";

/** Why a step, or the whole read, did not work. Becomes `ReadFailed` at the function's edge. */
export class Trouble extends Data.TaggedError("Trouble")<{
  readonly reason: Reason;
  readonly message: string;
}> {}
