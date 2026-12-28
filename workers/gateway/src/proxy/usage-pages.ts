// Claude accounts whose usage page was asked and gives no complete answer, as
// the proxy names them beside its inventory. Kept with that exact array, as
// usage-shape.ts does, and passed on by position, never by name.
import type { Route } from "pool-routing";

import type { ExpectedSlot } from "./client.ts";
import { readNamed } from "./named-accounts.ts";

export const usagePagesHeader = "x-pool-usage-pages";

export interface SilentPage {
  /** The account's place in the deployment's accounts file, from one. */
  readonly position: number;
  readonly provider: string;
  /** The page's last complete answer. Without one, the first question. */
  readonly since: number;
  /** Whether the page has answered since this sign-in or start. The account
   * serves on after that, and cannot serve before. */
  readonly answered: boolean;
  /** Claude's answers to requests do not name a limit they use either. The
   * proxy counts 1% for each, so the account closes after about 100. */
  readonly counted: boolean;
}

const words =
  /^(?<word>silent|never),(?<since>[1-9]\d{0,14})(?<counted>,counted)?$/u;
const parse = (detail: string) => {
  const { word, since, counted } = words.exec(detail)?.groups ?? {};
  return since === undefined
    ? undefined
    : {
        since: Number(since),
        answered: word === "silent",
        counted: counted !== undefined,
      };
};

const kept = new WeakMap<readonly Route[], readonly SilentPage[] | undefined>();
export const rememberUsagePages = (
  routes: readonly Route[],
  raw: string | null,
  slots: readonly ExpectedSlot[]
) => {
  kept.set(routes, readNamed(raw, slots, parse));
};
/** Undefined if the proxy said nothing that could be understood. */
export const usagePages = (routes: readonly Route[]) => kept.get(routes);
