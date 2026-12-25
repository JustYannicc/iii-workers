// What a sign-in's tab that came back to the console (open-when-back.ts) starts on the page: the wait
// that says on its row how the sign-in ended.
import type { PageRenderProps } from "@iii-dev/console-ui";
import * as Schema from "effect/Schema";

import type { Snapshot } from "./suites.ts";
import { signInsOf } from "./suites.ts";
import type { WaitAction } from "./waiting.ts";

const CameBack = Schema.Struct({
  attempt: Schema.String,
  service: Schema.String,
});
const cameBack = Schema.is(CameBack);
export type Back = Partial<typeof CameBack.Type>;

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
