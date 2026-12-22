// A tab signed in as an account: restored from the store, handed to the work, and read back into
// the store afterwards; and signing in again, from the vault or by revisiting the site's pages.
// Which account a call means and whether it may run is account-of.ts.
import { Cause, Effect, Exit, Option, Predicate, Semaphore } from "effect";

import {
  GUEST,
  markConnected,
  ownRecord,
  turnOf,
  visitorsOwn,
} from "./account-of.ts";
import type { Tab } from "./browser.ts";
import { SiteUnavailable } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { openTab } from "./gate.ts";
import { loginAllowed } from "./logins.ts";
import { signedInHere, signInBase } from "./origin.ts";
import { Pace } from "./pace.ts";
import type { Account, SignInFinished } from "./records.ts";
import { boundTo, differs, empty, rebased, strayHosts } from "./saved.ts";
import { capture, needsPerson, restore } from "./session.ts";
import { settings } from "./settings.ts";
import { isSignedIn, vaultSignIn } from "./signing.ts";
import type { Turn } from "./steps.ts";
import { Sessions } from "./store.ts";
import type { Saved } from "./store.ts";
import { forgetTokens } from "./tokens.ts";

const TAB_MS = 10 * 60_000;

/**
 * Runs `use` in a private tab signed in as the account, and saves the session the tab ends with
 * when the work succeeded and the session changed. The tab is closed whatever happens.
 */
export const asAccount = <A, E, R>(
  site: Site,
  rec: Account,
  saved: Saved,
  use: (tab: Tab) => Effect.Effect<A, E, R>,
  checking = false
) =>
  Effect.scoped(
    Effect.gen(function* signedIn() {
      const pace = yield* Pace;
      const turn = turnOf(site, yield* settings.get);
      const tab = yield* openTab(site, rec.account, {
        ttlMs: TAB_MS,
        visible: false,
      });
      const take = pace.turn(site.id, rec.account, turn.gapMs, turn.mostWaitMs);
      yield* boundTo(site, rec.account, saved);
      yield* restore(tab, saved, take, site.id);
      const result = yield* Effect.exit(use(tab));
      // Saved whether the work succeeded or not (a site that rotated its token during the run has
      // spent the old one), except when it ended needing a person, after a write's commit too:
      // then the tab holds a signed-out or challenged session, which must not replace the one that
      // may still work.
      const ended =
        Exit.isFailure(result) &&
        Option.exists(
          Cause.findErrorOption(result.cause),
          (e) =>
            Predicate.isTagged(e, "NeedsPerson") ||
            (Predicate.isTagged(e, "MaybeDone") &&
              Predicate.hasProperty(e, "needs") &&
              e.needs !== undefined)
        );
      const after = ended
        ? Option.none<Saved>()
        : yield* capture(tab, saved, site, checking, take).pipe(
            // Swallowed on purpose: the run's own result is returned below, failure included; a
            // session that cannot be read back after it is simply not saved.
            Effect.option
          );
      if (Option.isSome(after) && differs(saved, after.value)) {
        const written = checking
          ? saveIfCurrent(site, rec, saved, after.value, false)
          : saveChanges(site, rec.account, saved, after.value);
        // Swallowed on purpose: after a failed run its failure is what the caller gets; a save that
        // fails on top of it changes nothing it needs to know.
        yield* Exit.isSuccess(result) ? written : Effect.ignore(written);
      }
      return yield* result;
    })
  );

/** One lock per account around a session's read and write: one worker serves an engine's sessions. */
const locks = new Map<string, Semaphore.Semaphore>();
const saving = (key: string): Semaphore.Semaphore => {
  const held = locks.get(key) ?? Semaphore.makeUnsafe(1);
  locks.set(key, held);
  return held;
};

export const withSessionLock = (site: string, account: string) =>
  Semaphore.withPermit(saving(`${site}/${account}`));

/** Called under the account's lock, rebasing any captured changes. */
const persist = (
  site: Site,
  account: string,
  before: Saved,
  after: Saved,
  fresh: boolean
) =>
  Effect.gen(function* writeSession() {
    const sessions = yield* Sessions;
    const kept = yield* sessions.read(site.id, account);
    // A visitor's session for other hosts is not this call's: nothing of the one joins the other.
    const stored = account === GUEST ? visitorsOwn(site, kept) : kept;
    yield* sessions.write(
      site.id,
      account,
      Option.match(stored, {
        onNone: () => after,
        onSome: (latest) => rebased(latest, before, after),
      }),
      fresh && Option.isNone(stored) ? { fresh: true } : undefined
    );
  });

/**
 * Saves what a call changed in a session onto what is stored now (see `rebased`): calls that
 * overlap each other or a renewal do not write their old snapshots over newer sessions.
 */
export const saveChanges = (
  site: Site,
  account: string,
  before: Saved,
  after: Saved
) =>
  persist(site, account, before, after, false).pipe(
    withSessionLock(site.id, account)
  );

/** Saves a sign-in onto the latest session, keeping concurrent origin and cookie changes. */
export const saveSignIn = (
  site: Site,
  account: string,
  before: Saved,
  after: Saved
) =>
  persist(site, account, before, after, true).pipe(
    withSessionLock(site.id, account)
  );

/** Checks and renewals can outlive their account. A new start takes the same lock. */
const saveIfCurrent = (
  site: Site,
  rec: Account,
  before: Saved,
  saved: Saved,
  signIn: boolean,
  finished?: SignInFinished
) =>
  Effect.gen(function* finish() {
    const current = yield* ownRecord(rec, "save");
    if (Option.isNone(current)) {
      return yield* new SiteUnavailable({
        site: site.id,
        reason: "The account changed during sign-in.",
      });
    }
    yield* persist(site, rec.account, before, saved, signIn);
    if (signIn) {
      forgetTokens(site.id, rec.account);
      yield* markConnected(rec, { expected: current.value, finished });
    }
  }).pipe(withSessionLock(site.id, rec.account));

export const finishSignIn = (
  site: Site,
  rec: Account,
  before: Saved,
  saved: Saved,
  finished?: SignInFinished
) => saveIfCurrent(site, rec, before, saved, true, finished);

/** Signs in from the vault in a tab of its own and saves the session. */
export const renew = (site: Site, rec: Account, turn: Turn) =>
  Effect.gen(function* fromVault() {
    if (rec.login === undefined) {
      return yield* needsPerson(site, rec.account, "signed_out");
    }
    const { login } = rec;
    // Checked at every use: the record lives in `state`, which any worker can write.
    yield* loginAllowed(site, rec.account, login, false).pipe(
      Effect.catchTag("NotAllowed", () =>
        Effect.fail(needsPerson(site, rec.account, "sign_in_failed"))
      )
    );
    // Never typed into a host the account's session was not signed in on: a site record moved
    // behind register's back needs the person, who sees where the tab is.
    const sessions = yield* Sessions;
    const stored = yield* sessions.read(site.id, rec.account);
    if (Option.exists(stored, (s) => strayHosts(site, s).length > 0)) {
      return yield* needsPerson(site, rec.account, "sign_in_failed");
    }
    const before = Option.getOrElse(stored, () => empty);
    const base = signInBase(site, Option.getOrUndefined(stored), empty);
    const saved = yield* Effect.scoped(
      Effect.gen(function* signIn() {
        const tab = yield* openTab(site, rec.account, {
          ttlMs: TAB_MS,
          visible: false,
        });
        yield* vaultSignIn(tab, site, rec.account, login, turn);
        const pace = yield* Pace;
        const captured = yield* capture(
          tab,
          base,
          site,
          true,
          pace.turn(site.id, rec.account, turn.gapMs, turn.mostWaitMs)
        );
        return signedInHere(site, base, captured);
      })
    );
    yield* finishSignIn(site, rec, before, saved);
    return saved;
  }).pipe(
    Effect.catchTag("SecretUnavailable", () =>
      Effect.fail(needsPerson(site, rec.account, "sign_in_failed"))
    )
  );

/**
 * Opens the site as the account and lets its own pages renew what they renew on load (an app
 * that signs in again silently against its identity provider's cookie, a rolling cookie), then
 * saves what every origin holds. The session after it when the site says signed in; NeedsPerson
 * signed_out when it does not. No credential is used.
 */
export const refresh = (site: Site, rec: Account, saved: Saved, turn: Turn) =>
  Effect.gen(function* revisit() {
    const ok = yield* asAccount(
      site,
      rec,
      saved,
      (tab) => isSignedIn(tab, site, rec.account, turn),
      true
    );
    if (!ok) {
      return yield* needsPerson(site, rec.account, "signed_out");
    }
    const sessions = yield* Sessions;
    const after = yield* sessions.read(site.id, rec.account);
    return Option.getOrElse(after, () => saved);
  });
