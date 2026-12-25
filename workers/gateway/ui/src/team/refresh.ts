// The page's one Refresh. The forecast is left out: it replays the same history as the dials, and
// the planner takes one replay at a time.
import * as Atom from "effect/reactivity/Atom";

import type { Panel } from "./fresh-read.ts";
import { limitsRead } from "./live-limit-state.ts";
import {
  gauges,
  health,
  pool,
  tools,
  usageRead,
  weeklyLimits,
} from "./panels-state.ts";
import { planning } from "./planning-state.ts";

interface Read {
  readonly panel: Atom.Atom<Panel<unknown>>;
  readonly retry: Atom.Writable<unknown, undefined>;
}

/** Reads every panel again whose last read has ended. One still on its way is not asked twice. */
export const refreshPage = Atom.fnSync<undefined>()((_input, get) => {
  const reads: readonly Read[] = [
    pool,
    limitsRead,
    gauges,
    health,
    weeklyLimits,
    get(usageRead),
    tools,
    planning.read,
  ];
  for (const { panel, retry } of reads) {
    if (get.registry.get(panel).kind !== "reading") {
      get.set(retry, undefined);
    }
  }
});
