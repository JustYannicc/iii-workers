// What the Connections page says about every installed worker, from what each declares it needs to
// be connected (connect::connections::list): the workers that need something, each with what in
// plain words, and how many need nothing. Plain data, so its tests need no browser.
import type { listConnections } from "../../src/contracts.ts";

/** One worker's declaration, as connect lists it. */
export type Declared = (typeof listConnections.output.Type)["workers"][number];

export interface InstalledRow {
  readonly worker: string;
  /** What it needs, one line each, in the order it declares them. */
  readonly needs: readonly string[];
}

export interface Installed {
  readonly needing: readonly InstalledRow[];
  /** How many installed workers need nothing to be connected. */
  readonly nothing: number;
}

const sayNeed = (need: Declared["needs"][number]): string => {
  if (need === "account") {
    return "An account connected here";
  }
  if (need === "sign_in_by_hand") {
    return "A sign-in you finish by hand in iii's Browser";
  }
  return "setting" in need.key
    ? "A key in its own settings"
    : "A key set on the machine it runs on";
};

/**
 * Every installed worker that needs something, by name, and the count of those that need nothing.
 * A worker whose service has a row above (`shown`) is that row, and is not listed again.
 */
export const installedOf = (
  workers: readonly Declared[],
  shown: ReadonlySet<string> = new Set()
): Installed => ({
  needing: workers
    .flatMap(({ needs, worker }) =>
      needs.length === 0 || shown.has(worker)
        ? []
        : [{ needs: needs.map(sayNeed), worker }]
    )
    .toSorted((a, b) => a.worker.localeCompare(b.worker)),
  nothing: workers.filter(({ needs }) => needs.length === 0).length,
});
