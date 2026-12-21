// A keeper can announce a finished tab before its start call returns the tab's sign-in id.
// Keep those answers only until that call ends, including on failure or interruption.
import { Effect, Semaphore } from "effect";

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
  readonly withResult: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>;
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
            withResult: Semaphore.withPermit(Semaphore.makeUnsafe(1)),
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
    // A reconnect must see the account write and its tab result together.
    // Only an opening on this account needs to wait for that pair.
    withResult:
      (site: string, accountId: string | undefined) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) => {
        let guarded = effect;
        for (const opening of pending) {
          if (opening.site === site && opening.accountId === accountId) {
            guarded = opening.withResult(guarded);
          }
        }
        return guarded;
      },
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
