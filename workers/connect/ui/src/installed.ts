// What the Connections page says about every installed worker, from what each declares it needs to
// be connected (connect::connections::list): the workers that need something and have no row above,
// each with what in plain words, saying so where it cannot be done here, and how many need nothing.
// Plain data, so its tests need no browser.
import type { listConnections } from "../../src/contracts.ts";
import type { ServiceEntry } from "./suites.ts";

/** One worker's declaration, as connect lists it. */
export type Declared = (typeof listConnections.output.Type)["workers"][number];

export interface InstalledRow {
  readonly worker: string;
  /**
   * Why what it needs cannot be done on this page, said first, as a row that cannot start says
   * why before anything else; the page offers nothing to press for it.
   */
  readonly cannot: readonly string[];
  /** What it needs that can be done elsewhere, one line each, in the order it declares them. */
  readonly needs: readonly string[];
}

export interface Installed {
  readonly needing: readonly InstalledRow[];
  /** How many installed workers need nothing to be connected. */
  readonly nothing: number;
}

/**
 * Said of a worker that signs in (through connect or by hand) but has no row above: connect offers
 * no sign-in for any service of it, so nothing on the page can connect it.
 */
export const NO_SIGN_IN_HERE =
  "Can't be connected here yet: there's no sign-in for it.";

/** Said of a key made on the machine a worker runs on: the page cannot take it. */
export const KEY_ON_ITS_MACHINE =
  "Its key is set on the machine it runs on, so it can't be given here.";

/** A key in the worker's own settings: given there, not on this page. */
export const KEY_IN_ITS_SETTINGS = "A key in its own settings";

type Need = Declared["needs"][number];

/**
 * Whether a need cannot be met on this page. Only a worker with no row above is listed, so a
 * sign-in it needs is one the page cannot start, and a key made on its machine one it cannot take.
 */
const cannotHere = (need: Need): string | undefined => {
  if (need === "account" || need === "sign_in_by_hand") {
    return NO_SIGN_IN_HERE;
  }
  return "env" in need.key ? KEY_ON_ITS_MACHINE : undefined;
};

const rowOf = (worker: string, needs: readonly Need[]): InstalledRow => {
  const cannot = needs.flatMap((need) => cannotHere(need) ?? []);
  return {
    cannot: [...new Set(cannot)],
    needs: needs.flatMap((need) =>
      cannotHere(need) === undefined ? [KEY_IN_ITS_SETTINGS] : []
    ),
    worker,
  };
};

/**
 * The workers that have a row above: every one whose service connect lists (by the worker that
 * registered it, or its id where none is said) and every one with a sign-in of its own steps.
 */
export const rowsAbove = (
  services: readonly ServiceEntry[],
  stepWorkers: readonly string[]
): ReadonlySet<string> =>
  new Set([
    ...services.map((service) => service.owner ?? service.id),
    ...stepWorkers,
  ]);

/**
 * Every installed worker that needs something, by name, and the count of those that need nothing.
 * A worker with a row above (`shown`) is that row, and is not listed again.
 */
export const installedOf = (
  workers: readonly Declared[],
  shown: ReadonlySet<string> = new Set()
): Installed => ({
  needing: workers
    .flatMap(({ needs, worker }) =>
      needs.length === 0 || shown.has(worker) ? [] : [rowOf(worker, needs)]
    )
    .toSorted((a, b) => a.worker.localeCompare(b.worker)),
  nothing: workers.filter(({ needs }) => needs.length === 0).length,
});
