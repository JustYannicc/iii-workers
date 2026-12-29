// iii's storage worker, as far as the hub uses it: its functions and its failures in the hub's
// words. https://github.com/iii-hq/workers/tree/main/storage
import type { CallFailed } from "iii-effect/contract";

import { Refused } from "./model.ts";

export const STORAGE = "storage";

/** A failed call to the storage worker, in the model's words. */
export const refusedBy = (failed: CallFailed) =>
  new Refused({
    backend: STORAGE,
    reason:
      failed.code === "function_not_found"
        ? "iii's storage worker is not on this engine: add it (iii call compose::add worker=storage)"
        : `${failed.code}: ${failed.message}`.slice(0, 300),
  });
