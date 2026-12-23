// The person closed their sign-in's tab before iii had saved it. What the tab held a moment before
// is put to the site's own check in a tab of its own, so a finished sign-in is not thrown away.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { connectWith, testInTab } from "./check-unconfirmed.ts";
import type { Site } from "./contracts.ts";
import { noteExpiry } from "./expiry.ts";
import { keepSignIn, onceMore } from "./keep-sign-in.ts";
import type { Account, SignInFinished } from "./records.ts";
import type { HeldPage } from "./sign-in-notice.ts";

/** Whether the account is settled: connected, or kept to check again. Not when nobody is in. */
export const savedOnceClosed = (
  site: Site,
  rec: Account,
  { seemsIn, session: held }: HeldPage,
  finished: SignInFinished
) =>
  Effect.gen(function* closed() {
    const log = yield* EvlogLogger;
    const tested = yield* testInTab(site, rec.account, {
      origin: site.origins[0] ?? "",
      session: held,
    });
    log.set({ web: { closed_tab: tested.answer } });
    // A page that never looked like theirs is no sign-in to keep: they may have closed it to cancel.
    if (tested.answer === "no" || (tested.answer !== "yes" && !seemsIn)) {
      return false;
    }
    if (tested.answer === "yes") {
      const saved = yield* connectWith(site, rec, tested.session, {
        finished,
      }).pipe(onceMore);
      yield* noteExpiry(site, saved);
      return true;
    }
    const left = "session" in tested ? tested.session : undefined;
    yield* keepSignIn(site, rec, left ?? held, finished).pipe(onceMore);
    return true;
  });
