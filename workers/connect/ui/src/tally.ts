// What the Services card counts: how many rows each tab holds, suites and step rows together, and
// the one line under its title. Plain data, so its tests need no browser.
import { suitesUnder } from "./look.ts";
import type { Tab } from "./look.ts";
import { stepsUnder } from "./steps.ts";
import type { StepRow } from "./steps.ts";
import type { SuiteRow } from "./suites.ts";

/** How many rows each tab holds. */
export type Counts = Readonly<Record<Tab, number>>;

const TABS: readonly Tab[] = ["all", "attention", "connected", "available"];

/** How many rows each tab holds: a row counts where it stands for the person, never by its badge. */
export const countsOf = (
  suites: readonly SuiteRow[],
  steps: readonly StepRow[],
  refused = 0
): Counts => {
  const counts: Record<Tab, number> = {
    all: 0,
    attention: 0,
    available: 0,
    connected: 0,
  };
  for (const tab of TABS) {
    counts[tab] =
      suitesUnder(suites, tab).length + stepsUnder(steps, tab).length;
  }
  // Refusals need attention, but there is no service to connect yet.
  counts.attention += refused;
  return counts;
};

/** The line under the card's title: how many of all are done, and how many need the person. */
export const servicesLine = ({ all, attention, connected }: Counts): string => {
  const status = `${connected} of ${all} connected`;
  if (attention === 0) {
    return `${status}.`;
  }
  const needs = `${attention} ${attention === 1 ? "needs" : "need"} attention.`;
  return all === 0 ? needs : `${status}, ${needs}`;
};
