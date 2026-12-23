// The person closed their sign-in's tab before iii had saved it. What the tab held a moment before
// is put to the site's own check in a tab of its own, so a finished sign-in is not thrown away.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { connectWith, testInTab } from "./check-unconfirmed.ts";
import type { Site } from "./contracts.ts";
import { noteExpiry } from "./expiry.ts";
import { keepSignIn, onceMore } from "./keep-sign-in.ts";
import type { Account, SignInFinished } from "./records.ts";
import type { Saved } from "./store.ts";

/** Whether the account is settled: connected, or kept to check again. Not when nobody is in. */
export const savedOnceClosed = (
  site: Site,
  rec: Account,
  held: Saved,
  finished: SignInFinished
) =>
  Effect.gen(function* closed() {
    const log = yield* EvlogLogger;
    const tested = yield* testInTab(site, rec.account, {
      origin: site.origins[0] ?? "",
      session: held,
    });
    log.set({ web: { closed_tab: tested.answer } });
    if (tested.answer === "no") {
      return false;
    }
    if (tested.answer === "yes") {
      const saved = yield* connectWith(site, rec, tested.session, {
        finished,
      }).pipe(onceMore);
      yield* noteExpiry(site, saved);
      return true;
    }
    yield* keepSignIn(site, rec, held, finished).pipe(onceMore);
    return true;
  });
