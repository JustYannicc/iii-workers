// An approved write runs once. The kit's approvedWrite and approvedJson give each write a nonce;
// web-sessions spends it in iii's state right before the commit acts (a json write: right before
// it is sent), with compare-and-set, so a second run of the same approval is refused with nothing
// done. A sign-out renewal runs the same steps again within one call: a nonce this call spent
// still passes. Spent nonces are kept; each is a few bytes.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateSwap } from "iii-effect/state";

import { freshNonce } from "./approval.ts";
import { SiteUnavailable } from "./contracts.ts";
import type { Intent } from "./contracts.ts";

const SPENT = "web-sessions.spent";

const SpentBy = Schema.Struct({ run: Schema.String });

/** Spends `nonce` for this call: true the first time, and again within the same call. */
export const spend = (site: string, account: string, nonce: string) =>
  Effect.gen(function* spendOne() {
    const context = yield* Effect.context<IIIWorker>();
    const run = freshNonce();
    return call(stateSwap, {
      key: nonce,
      scope: SPENT,
      value: { account, run, site },
    }).pipe(
      Effect.map(
        ({ current, swapped }) =>
          swapped ||
          Option.match(Schema.decodeUnknownOption(SpentBy)(current), {
            onNone: () => false,
            onSome: (by) => by.run === run,
          })
      ),
      Effect.mapError(
        (e) =>
          new SiteUnavailable({
            reason: `could not record the approval as used (${e.message}); nothing was committed`,
            site,
          })
      ),
      Effect.provide(context)
    );
  });

/**
 * The spend a run makes at its commit: none for a read or an unapproved write; for an approved
 * write, its approval's nonce.
 */
export const spendingOf = (site: string, account: string, intent: Intent) =>
  Effect.gen(function* spending() {
    if (intent === "read" || intent.approval === undefined) {
      return Option.none<Effect.Effect<boolean, SiteUnavailable>>();
    }
    return Option.some(yield* spend(site, account, intent.approval.nonce));
  });
