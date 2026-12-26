// Checking a kept sign-in again: opened in a fresh tab, put to the site's own test, and made the
// account's session on a yes. A person asks for it, the account's own session ended, or the site's
// description changed in what the check depends on.
import { Clock, Effect, Option } from "effect";
import { asUnit, sayingChanges } from "iii-effect";

import { now, turnOf } from "./account-of.ts";
import { finishSignIn, isOutdated, TAB_MS } from "./accounts.ts";
import { storageKeys } from "./auth.ts";
import { check, TooFast } from "./contracts.ts";
import type { Site, Why } from "./contracts.ts";
import { openTab } from "./gate.ts";
import { beginCheck, endCheck, isBeingChecked, told } from "./kept.ts";
import { familyOf, signedInHere, signInBase } from "./origin.ts";
import { Pace } from "./pace.ts";
import type { Account } from "./records.ts";
import { addedOnto, empty, withoutCookiesFor } from "./saved.ts";
import { withSessionLock } from "./session-lock.ts";
import { capture, restore } from "./session.ts";
import { settings } from "./settings.ts";
import { Sessions } from "./store.ts";
import type { Saved, Unconfirmed } from "./store.ts";
import { showsSignIn } from "./turned-away.ts";
import {
  BY_HAND_MS,
  checkedBy,
  dropSignIn,
  dueByItself,
  siteAsKept,
  usableSignIn,
  waitLeft,
} from "./unconfirmed.ts";
import { verdictOf } from "./verdict.ts";
import { wholeSession } from "./whole-session.ts";

/** Who asks: the person, the end of the account's own session, or the hourly job. */
type Asked = "hand" | "lapse" | "itself";

/**
 * Takes the kept sign-in for one check, noting the time and the description before anything opens,
 * so a failed one is not repeated at once. One that runs is never joined by another.
 */
const take = (site: Site, rec: Account, asked: Asked) =>
  Effect.gen(function* taking() {
    const { account, state } = rec;
    const found = yield* usableSignIn(site, account);
    if (Option.isNone(found)) {
      return { state: "none" as const };
    }
    const kept = found.value;
    if (isBeingChecked(kept.id)) {
      return { state: "running" as const };
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const left = waitLeft(kept, nowMs, BY_HAND_MS);
    const early =
      asked === "itself" ? !dueByItself(site, kept, nowMs) : left > 0;
    if (early) {
      return { left, state: "early" as const };
    }
    const taken: Unconfirmed = {
      ...kept,
      checked_at: yield* now,
      checked_by: checkedBy(siteAsKept(site, kept)),
    };
    const sessions = yield* Sessions;
    yield* sessions.writeUnconfirmed(site.id, account, taken, {
      keys: storageKeys(site),
      ownWorks: state === "connected",
    });
    yield* beginCheck(kept.id);
    return { before: kept, kept: taken, state: "taken" as const };
  }).pipe(withSessionLock(site.id, rec.account));

/** Writes the kept sign-in again, unless it was discarded or a newer one took its place. */
const rewrite = (site: Site, { account, state }: Account, kept: Unconfirmed) =>
  Effect.gen(function* refresh() {
    const sessions = yield* Sessions;
    const current = yield* sessions.readUnconfirmed(site.id, account);
    if (Option.exists(current, ({ id }) => id === kept.id)) {
      yield* sessions.writeUnconfirmed(site.id, account, kept, {
        keys: storageKeys(site),
        ownWorks: state === "connected",
      });
    }
  }).pipe(withSessionLock(site.id, account));

/** What a site may ask of a tab nobody watches, whoever is signed in there. */
const ASKS: ReadonlySet<Why> = new Set<Why>([
  "captcha",
  "confirm_identity",
  "second_factor",
]);

/** The site's test on the kept sign-in in a tab of its own, and the session the tab ends with. */
export const testInTab = (
  site: Site,
  account: string,
  kept: Pick<Unconfirmed, "origin" | "session">
) =>
  Effect.gen(function* test() {
    const turn = turnOf(site, yield* settings.get);
    const pace = yield* Pace;
    const turnTaken = pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
    const opened = yield* openTab(site, account, {
      ttlMs: TAB_MS,
      visible: false,
    }).pipe(
      sayingChanges(`a tab for the kept sign-in of ${site.id}/${account}`, {
        say: "kind",
      }),
      Effect.map(Option.some),
      Effect.catchTag("BrowserFailed", () => Effect.succeedNone)
    );
    if (Option.isNone(opened)) {
      return { answer: "unopened" as const };
    }
    const tab = opened.value;
    yield* restore(tab, kept.session, turnTaken, site);
    const verdict = yield* verdictOf(tab, site, account, turn);
    if (verdict.answer === "yes") {
      const read = capture(
        tab,
        kept.session,
        site,
        "check",
        turnTaken,
        verdict.renewal
      );
      // Only a site that renews its header needs the page read again.
      const optional = read.pipe(
        // Swallowed on purpose: the check said yes to the session that was restored.
        Effect.orElseSucceed(() => kept.session)
      );
      const session = yield* verdict.renewal === undefined ? optional : read;
      return { answer: "yes" as const, session };
    }
    // A security check says nothing of the sign-in: what was kept stays as it was.
    if (verdict.answer === "no" && ASKS.has(verdict.reason.why)) {
      return { answer: "unknown" as const };
    }
    // A consent page is no sign-out: the person can agree to it and check again.
    if (verdict.answer === "no" && verdict.reason.why !== "consent") {
      return { answer: "no" as const };
    }
    // The check could not tell, and the page looks like a visitor's or cannot be looked at: what the
    // tab holds now may be one's, and never goes over what was kept.
    // Swallowed on purpose: a page that cannot be looked at counts as a visitor's.
    if (yield* showsSignIn(tab, site).pipe(Effect.orElseSucceed(() => true))) {
      return { answer: "unknown" as const };
    }
    const session = yield* wholeSession(
      tab,
      site,
      { held: kept.session, here: kept.origin },
      turnTaken
    );
    return { answer: "unknown" as const, session };
  }).pipe(
    Effect.scoped,
    sayingChanges(`checking the kept sign-in of ${site.id}/${account}`, {
      say: "kind",
    }),
    // A tab that broke or was not restored says nothing about the sign-in.
    Effect.catchTags({
      BrowserFailed: () => Effect.succeed({ answer: "unknown" as const }),
      NotAllowed: () => Effect.succeed({ answer: "unknown" as const }),
      SiteUnavailable: () => Effect.succeed({ answer: "unknown" as const }),
      TooFast: () => Effect.succeed({ answer: "unknown" as const }),
    })
  );

/** Connects the account with a session the site's check said yes to in a tab of its own. */
export const connectWith = (
  site: Site,
  rec: Account,
  session: Saved,
  signedIn: Parameters<typeof finishSignIn>[4]
) =>
  Effect.gen(function* connecting() {
    const sessions = yield* Sessions;
    const stored = yield* sessions.read(site.id, rec.account);
    // Another person's earlier cookies on these hosts are not part of this sign-in.
    const base = withoutCookiesFor(
      signInBase(site, Option.getOrUndefined(stored), empty),
      familyOf(site).map((origin) => new URL(origin).hostname)
    );
    return yield* finishSignIn(
      site,
      rec,
      Option.getOrElse(stored, () => empty),
      // Dated by its check: a call still on the account's old session looks for a newer one.
      signedInHere(site, base, {
        ...addedOnto(base, session),
        saved_at: yield* now,
      }),
      signedIn
    );
  });

/** What a check that was not made answers. */
const notTaken = (
  site: Site,
  taken: Exclude<Effect.Success<ReturnType<typeof take>>, { state: "taken" }>,
  asked: Asked
) =>
  Effect.gen(function* answered() {
    if (taken.state === "none") {
      return { answer: "none" as const };
    }
    if (asked !== "hand") {
      return { answer: "unknown" as const };
    }
    return taken.state === "running"
      ? { answer: "running" as const }
      : yield* new TooFast({
          retry_after_ms: Math.ceil(taken.left),
          site: site.id,
        });
  });

/** The check itself, of the sign-in as `take` gave it. */
const checkTaken = (
  registered: Site,
  rec: Account,
  { before, kept }: Readonly<Record<"before" | "kept", Unconfirmed>>,
  asked: Asked
) =>
  Effect.gen(function* checking() {
    yield* told(rec);
    const site = siteAsKept(registered, kept);
    // Nothing reached the site: the check did not happen, and may be made again at once.
    const notMade = rewrite(site, rec, before);
    const tested = yield* testInTab(site, rec.account, kept).pipe(
      Effect.tapErrorTag("RouteUnavailable", () => notMade)
    );
    if (tested.answer === "unopened") {
      yield* notMade;
      return { answer: "unknown" as const };
    }
    if (tested.answer === "yes") {
      const { session } = tested;
      const saved = yield* connectWith(site, rec, session, {
        kept: kept.id,
      }).pipe(
        // The check can have turned a cookie or a token over: what is kept is then the newer one.
        Effect.tapError(() =>
          // Swallowed on purpose: the failure that brought it here is the one said.
          rewrite(site, rec, { ...kept, session }).pipe(Effect.ignore)
        ),
        Effect.map(Option.some),
        // Discarded or replaced meanwhile, or a new sign-in is open: that one says what becomes of it.
        // Nothing else is that: a store that failed is said to whoever asked, and never read as a
        // word about the sign-in, nor is either to a job that would mark the account by it.
        Effect.catchTag("SiteUnavailable", (failure) =>
          asked === "hand" && isOutdated(failure)
            ? Effect.succeed(Option.none<Saved>())
            : Effect.fail(failure)
        )
      );
      return Option.isSome(saved)
        ? { answer: "yes" as const, saved: saved.value, site }
        : { answer: "unknown" as const };
    }
    if (tested.answer === "no") {
      yield* dropSignIn(site.id, rec.account, kept.id);
      return { answer: "no" as const };
    }
    if ("session" in tested && tested.session !== undefined) {
      // Such as a cookie the site turned over during the check.
      yield* rewrite(site, rec, {
        ...kept,
        session: tested.session,
      });
    }
    return { answer: "unknown" as const };
  });

const checkKept = (site: Site, rec: Account, asked: Asked) =>
  Effect.acquireUseRelease(
    take(site, rec, asked),
    (taken) =>
      Effect.gen(function* checking() {
        return taken.state === "taken"
          ? yield* checkTaken(site, rec, taken, asked)
          : yield* notTaken(site, taken, asked);
      }),
    (taken) =>
      taken.state === "taken" ? endCheck(rec, taken.kept.id) : Effect.void
  );

/**
 * The check a person asks for: TooFast within a minute of the last, and `running`, with nothing
 * started, while one is being made.
 */
export const checkByHand = (site: Site, rec: Account) =>
  checkKept(site, rec, "hand");

/** Every other check of a kept sign-in is an event of its own, not part of the call it runs in. */
const apart =
  (site: Site, rec: Account) =>
  <A, E, R>(self: Effect.Effect<A, E, R>) =>
    self.pipe(
      asUnit(`${check.id}#unconfirmed`, {
        web: { account: rec.account, site: site.id },
      })
    );

/** Before an account whose own session ended is marked signed out. */
export const checkOnLapse = (site: Site, rec: Account) =>
  Effect.gen(function* lapsed() {
    // Most accounts keep none: no event for those.
    const kept = yield* usableSignIn(site, rec.account);
    return Option.isNone(kept)
      ? { answer: "none" as const }
      : yield* checkKept(site, rec, "lapse").pipe(apart(site, rec));
  });

/** The hourly job's, once for each change of the description. */
export const checkByItself = (site: Site, rec: Account) =>
  checkKept(site, rec, "itself").pipe(apart(site, rec));
