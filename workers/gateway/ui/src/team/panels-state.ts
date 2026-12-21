// The team panels' state: what a managed team pool's dashboard reads, through the gateway alone.
// A gateway not configured for a team pool answers so, and no team panel is drawn.
import * as Atom from "effect/reactivity/Atom";

import {
  TeamNotConfigured,
  teamHealth,
  teamPool,
} from "../../../src/team/panels-contract.ts";
import { freshRead } from "./fresh-read.ts";

export const health = freshRead(
  teamHealth,
  {},
  (failure) => failure instanceof TeamNotConfigured
);

const readiness = freshRead(
  teamPool,
  {},
  (failure) => failure instanceof TeamNotConfigured
);

// Recheck a successful snapshot while the tab stays open. A failed read
// leaves Try again in place, and an unconfigured gateway has no timer.
export const POOL_REFRESH_MS = 30_000;
export const pool = {
  retry: readiness.retry,
  panel: Atom.make((get) => {
    const panel = get(readiness.panel);
    if (panel.kind === "shown") {
      const timer = setTimeout(() => {
        get.set(readiness.retry, undefined);
      }, POOL_REFRESH_MS);
      get.addFinalizer(() => {
        clearTimeout(timer);
      });
    }
    return panel;
  }),
};
