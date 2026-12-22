// The Browser panel a sign-in in iii's browser opens beside Connections. When the sign-in ends, the
// console shows Connections again, and the panel closes if the sign-ins are what opened it and
// nothing was opened in iii's browser since: a panel the person had open, or a tab that may wait for
// them there, stays. A console that does not answer, or has no such functions, is left as it is.
import { Effect } from "effect";
import { constUndefined } from "effect/Function";
import { call } from "iii-effect";

import {
  browserSessions,
  workspaceClose,
  workspaceList,
  workspaceOpen,
} from "./callees.ts";

const BROWSER = "ext:browser";
const CONNECTIONS = "ext:connect-accounts";

const openTabs = call(browserSessions, {}).pipe(
  Effect.map(({ sessions }) => sessions.map((tab) => tab.session_id))
);

/** The browser's tabs before a sign-in opens the panel, or none when the panel is open already. */
export type PanelBefore = ReadonlySet<string> | undefined;

export const panelBefore = Effect.gen(function* panelIsClosed() {
  const { tabs } = yield* call(workspaceList, {});
  return tabs.some((tab) => tab.screens.includes(BROWSER))
    ? undefined
    : new Set(yield* openTabs);
}).pipe(
  // Not known counts as open already: a panel is closed only when it is surely the sign-in's.
  Effect.orElseSucceed(constUndefined)
);

/** Shows Connections, and closes the panel when only tabs open `before` are left in it. */
export const leaveBrowserPanel = (before: PanelBefore) =>
  Effect.gen(function* leave() {
    yield* call(workspaceOpen, { screen: CONNECTIONS });
    if (
      before !== undefined &&
      (yield* openTabs).every((tab) => before.has(tab))
    ) {
      yield* call(workspaceClose, { screen: BROWSER });
    }
  }).pipe(
    Effect.tapError(() =>
      Effect.logWarning("the console did not go back to Connections")
    ),
    Effect.ignore
  );
