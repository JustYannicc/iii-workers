// Whether the hourly job still looks by itself at an account its site may have called signed out
// wrongly (signed-out-tries.ts makes the looks). The account list and the change event say it, so
// that whoever tells the person can wait for them.
import { Effect, Option } from "effect";

import type { changed, Site } from "./contracts.ts";
import { readMissed, sinceCheck } from "./missed.ts";
import type { Missed } from "./missed.ts";
import { accountKey, findSite } from "./records.ts";
import type { Account } from "./records.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";

export type Looks = Pick<typeof changed.input.Type, "looks_again">;

/** Whether another look may follow those made since the site said it. */
export const isMoreToCome = (made: Missed | undefined, s: Settings) =>
  made?.over !== true && (made?.count ?? 0) < s.signed_out_tries;

/**
 * The accounts looked at right now, and by how many jobs. A look is counted before it is made, so
 * the last one would otherwise seem over while it may still bring the account back.
 */
const underWay = new Map<string, number>();

/** Runs `look`, during which the account still says that a look is to come. */
export const whileLooking = <A, E, R>(
  { account, site }: Account,
  look: Effect.Effect<A, E, R>
) => {
  const key = accountKey(site, account);
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      underWay.set(key, (underWay.get(key) ?? 0) + 1);
    }),
    () => look,
    () =>
      Effect.sync(() => {
        const others = (underWay.get(key) ?? 1) - 1;
        if (others === 0) {
          underWay.delete(key);
        } else {
          underWay.set(key, others);
        }
      })
  );
};

const isCalledOut = ({ state, why }: Account) =>
  state === "needs_person" && why === "signed_out";

/** What a list says of it: nothing of an account no look is still to come for. */
export const shownLooks = (
  rec: Account,
  site: Site | undefined,
  kept: Missed | undefined,
  s: Settings
): Looks =>
  isCalledOut(rec) &&
  site?.signed_out_may_pass === true &&
  (isMoreToCome(sinceCheck(kept, rec), s) ||
    underWay.has(accountKey(rec.site, rec.account)))
    ? { looks_again: true }
    : {};

/** The same for the event of a change that leaves the account as `rec`. */
export const looksLeft = (rec: Account) =>
  isCalledOut(rec)
    ? Effect.gen(function* left() {
        const site = Option.getOrUndefined(yield* findSite(rec.site));
        const { missed } = yield* readMissed(rec.site, rec.account);
        return shownLooks(rec, site, missed, yield* settings.get);
      }).pipe(
        // Swallowed on purpose: the event is a hint, and the list it points to says it.
        Effect.orElseSucceed((): Looks => ({}))
      )
    : Effect.succeed<Looks>({});
