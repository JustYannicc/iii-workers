// A sign-in's tab that could not close itself comes back to the console here: connect sent it to
// the console's own address with a hash naming the service and the attempt (src/consoles.ts).
// iii's console has no address for a worker's page in the workspace and leaves a hash it does not
// know alone, so connect's script takes this one, drops it, and opens Connections at that row.
// The hash says only where to look: how the sign-in ended is read from connect, by its attempt.
import type { PageRenderProps } from "@iii-dev/console-ui";
import * as Schema from "effect/Schema";

import { BACK_HASH } from "../../src/back-hash.ts";
import type { Panels } from "./sign-in-tab.ts";
import type { Snapshot } from "./suites.ts";
import { signInsOf } from "./suites.ts";
import type { WaitAction } from "./waiting.ts";

export const CONNECTIONS_PAGE = "connect-accounts";

const CameBack = Schema.Struct({
  attempt: Schema.String,
  service: Schema.String,
});
const cameBack = Schema.is(CameBack);

/** What the hash of a tab that came back names: nothing for any other hash. */
export const backIn = (
  hash: string
): Partial<typeof CameBack.Type> | undefined => {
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

/** The wait that says on its row how the sign-in a tab came back from ended. */
export const waitForAttempt = (
  event: PageRenderProps["panelContext"],
  { accounts, clients, services }: Snapshot
): WaitAction | undefined => {
  const context = event?.context;
  if (!cameBack(context)) {
    return;
  }
  const { attempt, service } = context;
  const mcp = services.find(
    ({ id, takes }) => id === service && takes === "mcp_client"
  );
  if (mcp !== undefined) {
    return {
      entry: { attempt, mcp: {}, name: mcp.name, suite: mcp.id },
      type: "start",
    };
  }
  const suite = signInsOf(services, accounts, clients).find((row) =>
    row.services.some(({ id }) => id === service)
  );
  return suite === undefined
    ? undefined
    : {
        entry: { attempt, cameBack: true, name: suite.name, suite: suite.id },
        type: "start",
      };
};

// The console hands a page its last context again whenever the page is opened. Kept outside the
// page, which is made anew each time, so an old result is not said twice.
let taken: number | undefined;

/** The wait for a sign-in's tab that came back, the first time the page asks for it. */
export const takeReturn = (
  event: PageRenderProps["panelContext"],
  snapshot: Snapshot
): WaitAction | undefined => {
  if (event === undefined || event.id === taken) {
    return;
  }
  taken = event.id;
  return waitForAttempt(event, snapshot);
};
