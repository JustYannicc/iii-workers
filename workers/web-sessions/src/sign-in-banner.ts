// What the tab of a person's sign-in says beside its Continue button, and how a press gets here.
// While nobody is signed in, Continue ends nothing: the tab says what is missing and waits on.
import { Deferred, Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import type { Tab } from "./browser.ts";
import type { Site, Why } from "./contracts.ts";
import { firstOrigin } from "./origin.ts";
import { openSignIn } from "./sign-in-page.ts";
import { stillSigningIn } from "./turned-away.ts";
import type { Verdict } from "./verdict.ts";

export const AGAIN =
  "The page wasn't ready yet. Wait until it has loaded, then press the button again.";
const ASKED =
  "The site still asks you for something. Finish it here. If nothing happens then, press the button.";

/** What the tab's banner asks as it opens. */
export const firstWords = (site: Site, account: string) => {
  const where =
    site.origins[0] === firstOrigin(site) ? "" : ` on ${site.origins[0]}`;
  return `Sign in to ${site.name}${where} here, as the account "${account}". iii notices when you're in. If nothing happens, press the button.`;
};

const nobodyYet = (site: Site) =>
  `You're not signed in to ${site.name} yet. Finish here.`;

/** They seem to be in, and the site's check could not say so: only they can tell. */
const cannotTell = (site: Site) =>
  `Are you signed in to ${site.name}? Then press the button.`;

/** What a page asks of the person before they are signed in. They can still do it in the tab. */
const ASKS: ReadonlySet<Why> = new Set<Why>([
  "captcha",
  "confirm_identity",
  "consent",
  "payment_confirmation",
  "second_factor",
]);

/**
 * Continue as the browser answers it, or, when it was pressed from outside the tab and the browser
 * does not answer, three seconds later: a page can keep the browser from ever showing its banner,
 * and the browser then never says that Continue was pressed.
 */
export const continuing = (tab: Tab) =>
  Effect.gen(function* listening() {
    let pressed = yield* Deferred.make<boolean>();
    return {
      confirm: tab.confirm.pipe(
        Effect.tap((went) =>
          went ? Deferred.succeed(pressed, true) : Effect.void
        )
      ),
      handoff: (words: string, left: number) =>
        Effect.gen(function* waits() {
          if (left <= 0) {
            return false;
          }
          pressed = yield* Deferred.make<boolean>();
          return yield* tab
            .handoff(words, left, "I'm signed in")
            .pipe(
              Effect.raceFirst(
                Deferred.await(pressed).pipe(
                  Effect.tap(() => Effect.sleep("3 seconds"))
                )
              )
            );
        }),
    };
  });

/**
 * Whether Continue was pressed in the middle of signing in. The `first` such press is answered at
 * once, and the page stays as they left it. Pressed `again` right after, the site is asked, since
 * a page may only look like that.
 */
export const earlyPress = (tab: Tab, site: Site) => {
  let said = false;
  return stillSigningIn(tab, site).pipe(
    Effect.map((early) => {
      said = early && !said;
      if (said) {
        return "first" as const;
      }
      return early ? ("again" as const) : ("no" as const);
    })
  );
};

/** The answer to a first early press. */
export const tooEarly = (site: Site) =>
  Effect.gen(function* early() {
    const log = yield* EvlogLogger;
    log.set({ web: { continued_early: "still_signing_in" } });
    return nobodyYet(site);
  });

/** Says what is left to do, on the page to do it on. */
const stillToDo = <E, R>(
  tab: Tab,
  site: Site,
  why: Why,
  take: Effect.Effect<void, E, R>
) =>
  Effect.gen(function* left() {
    const log = yield* EvlogLogger;
    const asks = ASKS.has(why);
    log.set({ web: { continued_early: asks ? "asked" : "signed_out" } });
    if (asks) {
      return ASKED;
    }
    yield* take;
    yield* openSignIn(tab, site);
    return nobodyYet(site);
  });

/**
 * What the banner says after a check that was no yes, "closed" when the tab is gone, or nothing
 * when the sign-in may be kept as it is: they pressed Continue, and no page says they are not in.
 */
export const whatIsLeft = <E, R>(
  tab: Tab,
  site: Site,
  verdict: Exclude<Verdict, { readonly answer: "yes" }>,
  take: Effect.Effect<void, E, R>,
  by: { readonly early: boolean; readonly noticed: boolean }
) =>
  Effect.gen(function* after() {
    if (!(yield* tab.probe({}).pipe(Effect.isSuccess))) {
      return "closed" as const;
    }
    if (by.noticed) {
      // The banner stays while iii looks by itself. It goes now, since it says something new.
      yield* tab.confirm.pipe(Effect.ignore);
    }
    if (verdict.answer === "no" || by.early) {
      return yield* stillToDo(tab, site, verdict.reason.why, take);
    }
    return by.noticed ? cannotTell(site) : undefined;
  });
