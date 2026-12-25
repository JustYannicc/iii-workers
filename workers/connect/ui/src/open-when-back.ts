// A sign-in's tab that could not close itself comes back to the console here: connect sent it to
// the console's own address with a hash naming the service and the attempt (src/consoles.ts).
// iii's console has no address for a worker's page in the workspace and leaves a hash it does not
// know alone, so connect's script takes this one, drops it, and opens Connections at that row.
// The hash says only where to look: how the sign-in ended is read from connect, by its attempt.
//
// On its own, away from the page's state and the contracts: the console runs it on every visit.
import { BACK_HASH } from "../../src/back-hash.ts";
import type { Back } from "./come-back.ts";
import type { Panels } from "./sign-in-tab.ts";

export const CONNECTIONS_PAGE = "connect-accounts";

/** What the hash of a tab that came back names: nothing for any other hash. */
export const backIn = (hash: string): Back | undefined => {
  if (hash === BACK_HASH) {
    return {};
  }
  if (!hash.startsWith(`${BACK_HASH}/`)) {
    return;
  }
  const [service, attempt, ...rest] = hash
    .slice(BACK_HASH.length + 1)
    .split("/");
  const plain = /^[\w-]{1,100}$/u;
  return service !== undefined &&
    attempt !== undefined &&
    rest.length === 0 &&
    plain.test(service) &&
    plain.test(attempt)
    ? { attempt, service }
    : {};
};

/** Opens Connections when this console was opened by a sign-in's tab coming back. */
export const openWhenBack = (
  page: {
    readonly history: {
      readonly replaceState: (state: null, unused: string, url: string) => void;
    };
    readonly location: { readonly hash: string };
  },
  panels: Panels | undefined
) => {
  const back = backIn(page.location.hash);
  if (back === undefined || panels === undefined) {
    return;
  }
  // Read once: a reload opens the console as the person left it.
  page.history.replaceState(null, "", "#/");
  panels.open({ context: { ...back }, pageId: CONNECTIONS_PAGE });
};
