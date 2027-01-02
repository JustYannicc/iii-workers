// An approved write runs once. The kit's approvedWrite and approvedJson give each write a nonce;
// web-sessions spends it in iii's state right before the commit acts (a json write: right before
// it is sent), with compare-and-set, so a second run of the same approval is refused with nothing
// done. A sign-out renewal runs the same steps again within one call: a nonce this call spent
// still passes. Spent nonces are kept; each is a few bytes.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateSwap } from "iii-effect/state";

import { spellingsOf } from "./act.ts";
import { freshNonce } from "./approval.ts";
import { NotAllowed, SiteUnavailable } from "./contracts.ts";
import type { Intent, Site } from "./contracts.ts";
import { canonical } from "./preview.ts";
import { siteEntry } from "./registry.ts";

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
export const spendingOf = (site: Site, account: string, intent: Intent) =>
  Effect.gen(function* spending() {
    if (intent === "read" || intent.approval === undefined) {
      return Option.none<
        Effect.Effect<boolean, SiteUnavailable | NotAllowed>
      >();
    }
    const { approval } = intent;
    const once = yield* spend(site.id, account, approval.nonce);
    if (approval.act_digest === undefined) {
      return Option.some(once);
    }
    // Registration can change while the page loads or the button is covered.
    const { id } = approval.contract;
    const context = yield* Effect.context<IIIWorker>();
    const checked = Effect.gen(function* checkRegistration() {
      const entry = yield* siteEntry(site.id);
      const current = Option.getOrUndefined(entry)?.value.site;
      const words = spellingsOf(current?.acts, id);
      if (
        words === undefined ||
        canonical(words) !== canonical(spellingsOf(site.acts, id))
      ) {
        return yield* new NotAllowed({
          site: site.id,
          reason: "the site's button words changed before the click",
        });
      }
      return yield* once;
    });
    return Option.some(checked.pipe(Effect.provide(context)));
  });
