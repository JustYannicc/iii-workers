// A keeper can announce a finished tab before its start call returns the tab's sign-in id.
// Keep those answers only until that call ends, including on failure or interruption.
import { Effect } from "effect";

import type { Said } from "./said.ts";

interface Result {
  readonly account: string;
  readonly at: number;
  readonly reason: Said | undefined;
}

export interface WebOpening {
  readonly site: string;
  readonly accountId: string;
  readonly results: Map<string, Result>;
}

export const webOpenings = () => {
  const pending = new Set<WebOpening>();
  return {
    begin: (site: string, accountId: string) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const opening: WebOpening = { site, accountId, results: new Map() };
          pending.add(opening);
          return opening;
        }),
        (opening) => Effect.sync(() => pending.delete(opening))
      ),
    note: (
      site: string,
      record: { readonly account: string; readonly account_id?: string },
      results: ReadonlyMap<string | undefined, Said | undefined>,
      at: number
    ) => {
      for (const opening of pending) {
        if (site !== opening.site || record.account_id !== opening.accountId) {
          continue;
        }
        for (const [id, reason] of results) {
          if (id !== undefined && !opening.results.has(id)) {
            opening.results.set(id, { account: record.account, at, reason });
          }
        }
      }
    },
  };
};
