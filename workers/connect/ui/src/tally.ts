// Count the same rows the tabs render. Several ways to sign in still count once.
import type { Tab } from "./look.ts";
import { rowsUnder } from "./service-list.ts";
import type { ServiceRow } from "./service-list.ts";

export type Counts = Readonly<Record<Tab, number>>;

export const tabsOf = (
  rows: readonly ServiceRow[],
  tab: Tab = "all",
  keep?: ReadonlySet<string>,
  /** The rows, by name, whose dialog is open. */
  held?: ReadonlySet<string>
) => ({
  all: rows,
  attention: rowsUnder(
    rows,
    "attention",
    tab === "attention" ? keep : undefined,
    tab === "attention" ? held : undefined
  ),
  available: rowsUnder(
    rows,
    "available",
    tab === "available" ? keep : undefined,
    tab === "available" ? held : undefined
  ),
  connected: rowsUnder(
    rows,
    "connected",
    tab === "connected" ? keep : undefined,
    tab === "connected" ? held : undefined
  ),
});

export const countsOf = (under: ReturnType<typeof tabsOf>): Counts => ({
  all: under.all.length,
  attention: under.attention.length,
  available: under.available.length,
  connected: under.connected.length,
});

/** The line under the card's title: how many of all are done, and how many need the person. */
export const servicesLine = ({ all, attention, connected }: Counts): string => {
  const status = `${connected} of ${all} connected`;
  if (attention === 0) {
    return `${status}.`;
  }
  return `${status}, ${attention} ${attention === 1 ? "needs" : "need"} attention.`;
};
