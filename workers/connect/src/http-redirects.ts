// Which redirects there are, and which are followed. Shared by connect's own request code
// and the kit, so it imports neither.

/** The statuses that send a request elsewhere. */
export const REDIRECTS: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

/**
 * Whether a redirect is followed. For a GET each one is, which stays a GET. For a request that changes
 * something only a 307 or a 308 is: it asks for the same request again, so nothing was done yet. After
 * any other the service may have made the change and point to a page about it, whose answer says
 * nothing of the change: that redirect is the answer.
 */
export const isFollowed = (status: number, method: string): boolean =>
  method === "GET" || status === 307 || status === 308;
