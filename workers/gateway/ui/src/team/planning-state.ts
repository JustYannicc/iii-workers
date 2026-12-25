import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { currentPlanningStatus } from "health-contract/planning-status";
import type { PlanningReport } from "health-contract/planning-status";

import {
  TeamNotConfigured,
  teamPlanningStatus,
} from "../../../src/team/panels-contract.ts";
import { freshRead } from "./fresh-read.ts";
import type { Panel } from "./fresh-read.ts";
import { POOL_REFRESH_MS } from "./panels-state.ts";

const source = freshRead(
  teamPlanningStatus,
  {},
  (failure) => failure instanceof TeamNotConfigured
);

// Expiring the displayed result must not postpone the next read.
const polling = Atom.make((get) => {
  const read = get(source.panel);
  if (read.kind === "shown" || read.kind === "failed") {
    const retry = setTimeout(() => {
      get.set(source.retry, undefined);
    }, POOL_REFRESH_MS);
    get.addFinalizer(() => {
      clearTimeout(retry);
    });
  }
  return read;
});

export const planning = {
  /** The read itself, without what an earlier one said. */
  read: source,
  retry: source.retry,
  panel: Atom.make((get): Panel<PlanningReport> => {
    const read = get(polling);
    // Keep an existing warning during the refresh only until its original expiry.
    const prior = Option.getOrUndefined(get.self<Panel<PlanningReport>>());
    const visible =
      read.kind === "reading" &&
      (prior?.kind === "shown" || prior?.kind === "failed")
        ? prior
        : read;
    if (visible.kind !== "shown") {
      return visible;
    }
    const now = Date.now();
    if (!currentPlanningStatus(visible.value, now)) {
      return { kind: "failed", timedOut: false };
    }
    const expiry = setTimeout(() => {
      get.refreshSelf();
    }, visible.value.expiresAt - now);
    get.addFinalizer(() => {
      clearTimeout(expiry);
    });
    return visible;
  }),
};
