// Which redirects there are, and what each makes of a request. Shared by connect's own request code
// and the kit, so it imports neither.

/** The statuses that send a request elsewhere. */
export const REDIRECTS: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

/**
 * again: the request as it was, method and body (307 and 308). read: a GET without a body, for every
 * method with 303, and for a POST with 301 or 302. stop: nothing, for a PUT, a PATCH or a DELETE with
 * 301 or 302. A service may have made that change and point to its list: a read there would pass for
 * the change, and the change sent again would be a second one.
 */
export type Asks = "again" | "read" | "stop";

/** What a redirect asks for. */
export const asksFor = (status: number, method: string): Asks => {
  if (status === 307 || status === 308) {
    return "again";
  }
  return status === 303 || method === "GET" || method === "POST"
    ? "read"
    : "stop";
};
