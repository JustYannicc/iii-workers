// Which page the gateway draws for the mode it reports. Only a gateway that reports a team mode
// mounts the team panels, and they draw nothing unless it serves a team pool; the personal page,
// and a page whose mode is still unknown or unreadable, mount none and read nothing of them.
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { poolMode } from "../../../src/pool-contracts.ts";

export type Mounted = "personal" | "team" | "checking";

export const pageFor = <E>(
  mode: AsyncResult.AsyncResult<typeof poolMode.output.Type, E>
): Mounted => {
  if (!AsyncResult.isSuccess(mode)) {
    return "checking";
  }
  return mode.value.mode === "personal" ? "personal" : "team";
};

/** The team panels a page mounts: none on the personal page, nor while the mode is unknown. */
export const teamPanelsFor = (
  page: Mounted
): readonly (
  | "pool"
  | "limits"
  | "gauges"
  | "health"
  | "weeks"
  | "usage"
  | "tools"
  | "forecast"
  | "planning"
)[] =>
  page === "team"
    ? [
        "pool",
        "limits",
        "gauges",
        "health",
        "weeks",
        "usage",
        "tools",
        "forecast",
        "planning",
      ]
    : [];
