import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import type { WeekReport } from "health-contract/claude-weeks";

import { laterIfVisible } from "../pool/visible.ts";
import type { Panel } from "./fresh-read.ts";
import { claudeWeeks, weeklyLimits } from "./panels-state.ts";

/** Watch captures the accounts once a minute, and a reading holds for two. */
const CAPTURE_MS = 60_000;
/** A read takes a moment. This long before a reading runs out, the next one is asked for. */
const AHEAD_MS = 5000;

/** The page's document. A hidden one is not read for. */
export const pageDocument = Atom.make(() => document);

// The next read counts from the last one: a reading that runs out on screen must not postpone it.
const polling = Atom.make((get) => {
  const read = get(weeklyLimits.panel);
  if (read.kind === "shown" || read.kind === "failed") {
    const left = read.kind === "shown" ? read.value.expiresAt - Date.now() : 0;
    // One about to run out is not asked for again before the next capture can be there.
    const wait =
      left > 2 * AHEAD_MS ? Math.min(left - AHEAD_MS, CAPTURE_MS) : CAPTURE_MS;
    // The person's return to a hidden tab reads by itself.
    get.addFinalizer(
      laterIfVisible(get(pageDocument), wait, () => {
        get.set(weeklyLimits.retry, undefined);
      })
    );
  }
  return read;
});

/** The panel as it is drawn: what it said stays during the next read, a reading until it runs out. */
export const weeks = Atom.make((get): Panel<WeekReport> => {
  get(polling);
  const panel = get(claudeWeeks.panel);
  const prior = Option.getOrUndefined(get.self<Panel<WeekReport>>());
  if (panel.kind !== "reading" || prior === undefined) {
    return panel;
  }
  if (prior.kind !== "shown") {
    return prior;
  }
  const left = prior.value.expiresAt - Date.now();
  if (left <= 0) {
    return panel;
  }
  const timer = setTimeout(() => {
    get.refreshSelf();
  }, left);
  get.addFinalizer(() => {
    clearTimeout(timer);
  });
  return prior;
});
