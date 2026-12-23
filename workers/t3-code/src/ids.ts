// Ids this worker gives T3. T3 takes a client's own ids and answers a repeated command as it did
// the first time, so an id made from the request makes a repeat harmless.
import { createHash } from "node:crypto";

/** Every id iii gives T3 starts with this, so what came from iii is known when T3 sends it back. */
export const FROM_III = "iii:";

/** An id for `parts`, the same for the same parts. */
export const idFor = (...parts: readonly string[]) =>
  `${FROM_III}${createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 32)}`;
