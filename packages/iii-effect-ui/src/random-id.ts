/**
 * 128 random bits. Not `crypto.randomUUID`: browsers offer it only on secure pages, and iii's
 * console is often reached over plain http on a private network. Numbers rather than hex, whose
 * encoder every page would carry for this alone.
 */
export const randomId = () =>
  crypto.getRandomValues(new Uint32Array(4)).join("-");
