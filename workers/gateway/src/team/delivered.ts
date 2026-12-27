import type { ServerResponse } from "node:http";
import { finished } from "node:stream/promises";

/** Settles once the caller has the whole answer or is gone. Never rejects. */
export const delivered = async (res: ServerResponse) => {
  try {
    await finished(res, { cleanup: true });
  } catch {
    // The caller left. Nothing remains to deliver.
  }
};
