// What the tab of a person's sign-in says beside its button. While nobody is signed in the button
// ends nothing: the tab says what is missing and waits on. The words never name the button, since
// a browser that does not know our label for it shows its own.
import { Clock, Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import type { Tab } from "./browser.ts";
import { isAllHere } from "./capture.ts";
import type { Site, Why } from "./contracts.ts";
import { firstOrigin } from "./origin.ts";
import { openSignIn } from "./sign-in-page.ts";
import type { SignInTab } from "./sign-in-tab.ts";
import { stillSigningIn } from "./signing-in.ts";
import type { Verdict } from "./verdict.ts";

export const AGAIN =
  "The page wasn't ready yet. Wait until it has loaded, then press the button.";
const ASKED =
  "The site still asks you for something. Finish it here. If nothing happens then, press the button.";

/** What the tab's banner asks as it opens. */
export const firstWords = (site: Site, account: string) => {
  const where =
    site.origins[0] === firstOrigin(site) ? "" : ` on ${site.origins[0]}`;
  if (site.ends_by_hand === true) {
    return `Sign in to ${site.name}${where} here, as the account "${account}", and choose what it should use, such as the profile. Then press the button.`;
  }
  const words = `Sign in to ${site.name}${where} here, as the account "${account}". iii notices when you're in. If nothing happens, press the button.`;
  // Part of such a sign-in is on another host, which cannot be read any more once the tab is gone.
  return isAllHere(site)
    ? words
    : `${words} Leave this tab open until Connections says Connected.`;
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

/** How long a second press still means that they insist. */
const INSISTS_MS = 30_000;
/** The same on a page that waits for them elsewhere: they find their phone and approve first. */
const APPROVES_MS = 5 * 60_000;

/**
 * Whether the button was pressed in the middle of signing in. Such a press is answered at once
 * ("first"), and the page stays as they left it. Pressed right after on the same page, the site is
 * asked, since a page may only look like that: "again" where it still asks for something typed. A
 * page that only waits, as for an approval on a phone, stays once more ("waits"), since asking the
 * site leaves it, and what they approve then goes nowhere.
 */
export const earlyPress = (tab: Tab, site: Site) => {
  let last:
    | { readonly at: number; readonly page: string; readonly times: number }
    | undefined;
  return Effect.gen(function* pressed() {
    const seen = yield* stillSigningIn(tab, site);
    const page = seen?.page;
    const at = yield* Clock.currentTimeMillis;
    const within = seen?.waits === true ? APPROVES_MS : INSISTS_MS;
    const insists = last?.page === page && at - (last?.at ?? 0) < within;
    const times = insists ? (last?.times ?? 0) + 1 : 1;
    const stays = times < (seen?.waits === true ? 3 : 2);
    last = page !== undefined && stays ? { at, page, times } : undefined;
    if (seen === undefined) {
      return "no";
    }
    if (stays) {
      return times === 1 ? "first" : "waits";
    }
    // A page that asks for nothing may be where they ended up: then they are believed.
    return seen.asks ? "again" : "no";
  });
};

type EarlyPress = Effect.Success<ReturnType<typeof earlyPress>>;

/** Whether an early press leaves the page as it is, and is only answered. */
export const isOnlyAnswered = (press: EarlyPress): press is "first" | "waits" =>
  press === "first" || press === "waits";

/** The answer to such a press. */
export const tooEarly = (site: Site, press: "first" | "waits") =>
  Effect.gen(function* early() {
    const log = yield* EvlogLogger;
    log.set({ web: { continued_early: "still_signing_in" } });
    if (press === "waits") {
      return `${site.name} may be waiting for you, such as on your phone. Approve it there and give this page a moment. If nothing moves, press the button again.`;
    }
    return `It looks like you're still signing in to ${site.name}. If you're already in, press the button again.`;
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
    // A page that does not load now ends nothing: they can load it again themselves.
    yield* take.pipe(Effect.andThen(openSignIn(tab, site)), Effect.ignore);
    return nobodyYet(site);
  });

/**
 * What follows a check that saved nothing: new words for the banner, the reason the sign-in ends
 * with, or neither, when what the tab holds may be kept as it is, since no page says they are not in.
 */
export const whatIsLeft = <E, R>(
  tab: SignInTab,
  site: Site,
  verdict: Verdict,
  take: Effect.Effect<void, E, R>,
  by: {
    readonly early: boolean;
    readonly end: "noticed" | "over" | "pressed";
    /** iii noticed them once, and the check could not tell: never lost when the time is up. */
    readonly seemsIn: boolean;
  }
) =>
  Effect.gen(function* after() {
    const keep = { next: "keep" as const };
    if (by.end === "noticed") {
      // The hand-off stayed open while iii looked by itself. It ends before another one starts: the
      // browser gives a press to the oldest that is open.
      yield* tab.confirm.pipe(Effect.ignore);
    }
    if (verdict.answer === "yes") {
      return keep;
    }
    const { answer, reason } = verdict;
    if (by.end === "over") {
      return by.seemsIn && answer === "unknown"
        ? keep
        : {
            next: "fail" as const,
            reason:
              // Nobody was seen to be in: what ended is their time, whatever the check met.
              reason.why === "signed_out" ||
              (reason.why === "sign_in_unavailable" && !by.seemsIn)
                ? {
                    ...reason,
                    fix: undefined,
                    why: "sign_in_incomplete" as const,
                  }
                : reason,
          };
    }
    const status = yield* tab.status;
    if (status !== "open") {
      return { next: status };
    }
    if (answer === "no" || by.early) {
      const words = yield* stillToDo(tab, site, reason.why, take);
      return { next: "ask" as const, words };
    }
    return by.end === "noticed"
      ? { next: "ask" as const, words: cannotTell(site) }
      : keep;
  });
