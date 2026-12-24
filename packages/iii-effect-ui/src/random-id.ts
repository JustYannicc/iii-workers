import * as Hex from "effect/encoding/Hex";

/**
 * 16 random bytes as hex. Not `crypto.randomUUID`: browsers offer it only on secure pages, and
 * iii's console is often reached over plain http on a private network.
 */
export const randomId = () =>
  Hex.encode(crypto.getRandomValues(new Uint8Array(16)));
