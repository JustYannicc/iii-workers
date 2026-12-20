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
  checkAccount: boolean;
}

export const webOpenings = () => {
  const pending = new Set<WebOpening>();
  return {
    begin: <R>(
      site: string,
      accountId: string,
      checkAccount: Effect.Effect<void, never, R>
    ) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const opening: WebOpening = {
            site,
            accountId,
            results: new Map(),
            checkAccount: false,
          };
          pending.add(opening);
          return opening;
        }),
        (opening) =>
          Effect.suspend(() => {
            pending.delete(opening);
            return opening.checkAccount ? checkAccount : Effect.void;
          })
      ),
    note: (
      site: string,
      record: { readonly account: string; readonly account_id?: string },
      results: ReadonlyMap<string | undefined, Said | undefined>,
      at: number
    ) => {
      let deferAccount = false;
      for (const opening of pending) {
        if (site !== opening.site || record.account_id !== opening.accountId) {
          continue;
        }
        for (const [id, reason] of results) {
          if (id === undefined) {
            // This could be the previous account state. Check again once the keeper answers.
            opening.checkAccount = true;
            deferAccount = true;
          } else if (!opening.results.has(id)) {
            opening.results.set(id, { account: record.account, at, reason });
          }
        }
      }
      return deferAccount;
    },
  };
};
