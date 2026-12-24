// What holds a write to what its caller sent, where it is served. A field its schema leaves out refuses
// the call: the caller gets `CallFailed` with code `invalid_input` and the field's path, whatever
// failures the contract declares. The contract alone says which functions are held (`isClosed`), so a
// page that only calls them loads none of this.
import { constUndefined, memoize } from "effect/Function";

import { isClosed } from "./contract.ts";
import type { AnySpec } from "./contract.ts";
import { strayIn } from "./takes-only.ts";
import { isTakesOnly } from "./taking-schema.ts";

/**
 * Why a call that the function's schema has read is refused all the same, or undefined. Throws, by the
 * function's id, where nothing can tell which fields a call may have: `implement` asks for it first,
 * so such a function is not served.
 */
export const strayOf = memoize((spec: AnySpec) => {
  if (!isClosed(spec) || isTakesOnly(spec.input.ast)) {
    // It leaves such a field out, or its input refuses it by itself.
    return constUndefined;
  }
  try {
    return strayIn(spec.json.input);
  } catch (error) {
    throw new Error(`${spec.id}: ${String(error)}`, { cause: error });
  }
});
