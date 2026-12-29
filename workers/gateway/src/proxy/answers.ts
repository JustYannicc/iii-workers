// Whether the answers of each ChatGPT account can stand in for its usage page,
// and since when that page is silent, as the proxy says beside its inventory.
// Kept with that exact array, as
// usage-pages.ts does, and passed on by position, never by name.
import type { Route } from "pool-routing";

import type { ExpectedSlot } from "./client.ts";
import { readNamed } from "./named-accounts.ts";

export const answersHeader = "x-pool-answers";

/** `proven`: its answers have said the same as the page for an hour.
 * `closed`: they have, but something has closed the account since, until the
 * page answers. `learning`: they have not done so for long enough yet. `differs`: the last
 * ones lacked something or said something else. `workspace`: its plan is not a
 * personal one, so its answers do not count. */
const words = ["proven", "closed", "learning", "differs", "workspace"] as const;

export interface AnswersWord {
  /** The account's place in the deployment's accounts file, from one. */
  readonly position: number;
  readonly provider: string;
  readonly word: (typeof words)[number] | "other";
  /** Only while the usage page is silent: its last complete answer, or without
   * one the first question. */
  readonly since?: number;
  /** Beside `since`: whether the page has answered since this sign-in or start.
   * A `proven` account serves on for a day after that. */
  readonly answered?: boolean;
}

const entry =
  /^(?<word>[a-z_]+)(?:,(?<page>silent|never),(?<since>[1-9]\d{0,14}))?$/u;
const parse = (detail: string) => {
  const { word, page, since } = entry.exec(detail)?.groups ?? {};
  return word === undefined
    ? undefined
    : {
        // A later proxy can know more words.
        word: words.find((known) => known === word) ?? ("other" as const),
        ...(since !== undefined && {
          since: Number(since),
          answered: page === "silent",
        }),
      };
};

const kept = new WeakMap<
  readonly Route[],
  readonly AnswersWord[] | undefined
>();
export const rememberAnswers = (
  routes: readonly Route[],
  raw: string | null,
  slots: readonly ExpectedSlot[]
) => {
  kept.set(routes, readNamed(raw, slots, parse));
};
/** Undefined if the proxy said nothing that could be understood. */
export const answers = (routes: readonly Route[]) => kept.get(routes);
