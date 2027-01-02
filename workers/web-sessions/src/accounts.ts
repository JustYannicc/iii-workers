// A tab signed in as an account: restored from the store, handed to the work, and read back into
// the store afterwards; and signing in again, from the vault or by revisiting the site's pages.
// Which account a call means and whether it may run is account-of.ts.
import { Cause, Clock, Effect, Exit, Option, Predicate } from "effect";

import {
  GUEST,
  markConnected,
  ownRecord,
  turnOf,
  visitorsOwn,
} from "./account-of.ts";
import { renewalWindow } from "./app-check.ts";
import type { RenewalWindow } from "./app-check.ts";
import { freshUntil, storageKeys } from "./auth.ts";
import type { Tab } from "./browser.ts";
import { SiteUnavailable } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { endsSoon, noteRenewedEarly } from "./expiry.ts";
import { openTab } from "./gate.ts";
import { noteKept } from "./kept.ts";
import { loginAllowed } from "./logins.ts";
import { renewalWorked } from "./missed.ts";
import { signedInHere, signInBase } from "./origin.ts";
import { Pace } from "./pace.ts";
import { activeSignIn, findAccount } from "./records.ts";
import type { Account, SignInFinished } from "./records.ts";
import {
  boundTo,
  differs,
  empty,
  rebased,
  signedInOver,
  strayHosts,
} from "./saved.ts";
import { withSessionLock } from "./session-lock.ts";
import { capture, needsPerson, restore } from "./session.ts";
import { settings } from "./settings.ts";
import { countSignIn } from "./sign-in-count.ts";
import { isSignedIn, vaultSignIn } from "./signing.ts";
import type { Turn } from "./steps.ts";
import { Sessions } from "./store.ts";
import type { Saved, StoreFailed } from "./store.ts";
import { forgetTokens } from "./tokens.ts";
import type { Undo } from "./tokens.ts";
import { asksToSignIn, maySave, noteNotSaved } from "./turned-away.ts";

export const TAB_MS = 10 * 60_000;

/** What an answer needs of the sessions behind it. */
interface Kept<A> {
  /** The answer stands when its session cannot be saved: a read's, or a call already sent. */
  readonly answers: boolean;
  /** Takes the sessions the work began and ended with, saved or not: withheld from the answer. */
  readonly held: Saved[];
  /** Whether what came back says the site turned the account away: its session is not saved. */
  readonly turnedAway?: (value: A) => boolean;
  /** The session just before what came back, saved in place of the one it left. */
  readonly before?: () => Saved | undefined;
  /** What a page's token fetch may have spoiled: the session before it is saved in its place. */
  readonly undo?: Undo;
  /** What the work itself has saved on the way, oldest first: its own to replace at the end. */
  readonly early?: readonly Saved[];
}

/** Whether the work ended needing a person, after a write's commit too. */
const needsSomeone = <A, E>(result: Exit.Exit<A, E>) =>
  Exit.isFailure(result) &&
  Option.exists(
    Cause.findErrorOption(result.cause),
    (e) =>
      Predicate.isTagged(e, "NeedsPerson") ||
      (Predicate.isTagged(e, "MaybeDone") &&
        Predicate.hasProperty(e, "needs") &&
        e.needs !== undefined)
  );

/** Whether what came back says that the site turned the account away. */
const isRefused = <A, E>(
  result: Exit.Exit<A, E>,
  { turnedAway }: Partial<Kept<A>>
) => Exit.isSuccess(result) && turnedAway?.(result.value) === true;

/**
 * The session to save of what the work left in the tab, `after`: none when the page is one for a
 * visitor, and the one before the answer when that turned the account away.
 */
const toSave = <A, E>(
  tab: Tab,
  site: Site,
  rec: Account,
  result: Exit.Exit<A, E>,
  after: Option.Option<Saved>,
  options: Partial<Kept<A>>
) => {
  // A visitor is signed out by design.
  if (rec.account === GUEST) {
    return Effect.succeed(after);
  }
  const refused = isRefused(result, options);
  const { undo } = options;
  // Where nothing is saved of the work, as when it needs the person, nothing is of its undoing.
  const unspoiled =
    undo?.failed === true && Option.isSome(after)
      ? Option.fromUndefinedOr(undo.before)
      : after;
  const left = refused ? Option.fromUndefinedOr(options.before?.()) : unspoiled;
  // A refused call may be sent again on the same event, and saved then: nothing is said of this one.
  const saves = refused
    ? asksToSignIn(tab, site).pipe(
        Effect.map((away) => !away),
        Effect.orElseSucceed(() => false)
      )
    : maySave(tab, site);
  // Looked at after the read, which leaves the tab where it is: a page can move to its form while
  // it is read. A tab that cannot be looked at any more may have.
  return Option.isNone(left)
    ? Effect.succeed(left)
    : saves.pipe(Effect.map((may) => (may ? left : Option.none<Saved>())));
};

/** Says what came of a renewal before the end, where the check tried one. */
const noteTried = (
  site: Site,
  saved: Saved,
  renewal: RenewalWindow,
  after: Option.Option<Saved>
) => {
  if (renewal?.early.tried !== true) {
    return Effect.void;
  }
  // An app can write the very token back that was taken out: that one is no newer.
  const until = Option.isSome(after) ? freshUntil(site, after.value) : 0;
  return noteRenewedEarly((until ?? 0) > (freshUntil(site, saved) ?? 0));
};

/**
 * Runs `use` in a private tab signed in as the account, and saves the session the tab ends with
 * when the work succeeded and the session changed, unless the site turned the account away. The
 * tab is closed whatever happens.
 */
const inTab = <A, E, R>(
  site: Site,
  rec: Account,
  saved: Saved,
  use: (tab: Tab, renewal: RenewalWindow) => Effect.Effect<A, E, R>,
  options: { readonly checking?: boolean } & Partial<Kept<A>> = {}
) =>
  Effect.scoped(
    Effect.gen(function* signedIn() {
      const { answers = false, checking = false, held } = options;
      const pace = yield* Pace;
      const turn = turnOf(site, yield* settings.get);
      const tab = yield* openTab(site, rec.account, {
        ttlMs: TAB_MS,
        visible: false,
      });
      const take = pace.turn(site.id, rec.account, turn.gapMs, turn.mostWaitMs);
      yield* boundTo(site, rec.account, saved);
      yield* restore(tab, saved, take, site);
      const nowMs = yield* Clock.currentTimeMillis;
      const renewal = checking
        ? renewalWindow(site, endsSoon(site, freshUntil(site, saved), nowMs))
        : undefined;
      const result = yield* Effect.exit(use(tab, renewal));
      // Saved whether the work succeeded or not (a site that rotated its token during the run has
      // spent the old one), except when it ended needing a person, after a write's commit too:
      // then the tab holds a signed-out or challenged session, which must not replace the one that
      // may still work.
      const ended = needsSomeone(result);
      const failedCheck =
        checking && (Exit.isFailure(result) || result.value === false);
      let after = Option.none<Saved>();
      // A renewal before the end that failed left the tab without the credential that still works.
      if (!ended && !failedCheck && renewal?.early.failed !== true) {
        const read = capture(
          tab,
          saved,
          site,
          checking ? "check" : "run",
          take,
          renewal
        );
        // A renewed call must never retry with the session that was just refused.
        const optional = read.pipe(
          Effect.tapError(() =>
            // A check's event lists what it could not read by itself, and a refused call may be
            // sent again.
            checking || rec.account === GUEST || isRefused(result, options)
              ? Effect.void
              : noteNotSaved({ why: "not_looked_at" })
          ),
          // Swallowed on purpose: a normal run returns its own result even when capture fails.
          Effect.option
        );
        after =
          renewal === undefined
            ? yield* optional
            : Option.some(
                yield* read.pipe(
                  Effect.tapError(() => noteTried(site, saved, renewal, after))
                )
              );
      }
      yield* noteTried(site, saved, renewal, after);
      held?.push(saved, ...Option.toArray(after));
      const next = checking
        ? after
        : yield* toSave(tab, site, rec, result, after, options);
      let latest = saved;
      if (Option.isSome(next) && differs(saved, next.value)) {
        const changes = saveChanges(
          site,
          rec.account,
          saved,
          next.value,
          options.early
        );
        const unchecked = answers
          ? savedOrLogged(changes).pipe(Effect.as(next.value))
          : changes;
        const written = checking
          ? saveIfCurrent(site, rec, saved, next.value)
          : unchecked;
        if (Exit.isSuccess(result)) {
          latest = yield* written;
        } else {
          // Swallowed on purpose: a failed save must not hide the run's original failure.
          yield* Effect.ignore(written);
        }
      }
      return { saved: latest, value: yield* result };
    })
  );

export const asAccount = <A, E, R>(
  site: Site,
  rec: Account,
  saved: Saved,
  kept: Kept<A>,
  use: (tab: Tab) => Effect.Effect<A, E, R>
) => inTab(site, rec, saved, use, kept).pipe(Effect.map(({ value }) => value));

/** Return the session the check actually saved, including any concurrent changes. */
export const checkSession = (
  site: Site,
  rec: Account,
  saved: Saved,
  turn: Turn
) =>
  inTab(
    site,
    rec,
    saved,
    (tab, renewal) => isSignedIn(tab, site, rec.account, turn, renewal),
    { checking: true }
  );

/** Called under the account's lock, rebasing any captured changes. */
const persist = (
  site: Site,
  account: string,
  before: Saved,
  after: Saved,
  signIn: boolean,
  tried: readonly Saved[] = []
) =>
  Effect.gen(function* writeSession() {
    const sessions = yield* Sessions;
    const kept = yield* sessions.read(site.id, account);
    // A visitor's session for other hosts is not this call's: nothing of the one joins the other.
    const stored = account === GUEST ? visitorsOwn(site, kept) : kept;
    const next = Option.match(stored, {
      onNone: () => after,
      onSome: (latest) => {
        if (signIn) {
          // As `signInBase` has it.
          const began = site.sign_in_at === undefined ? "empty" : "stored";
          return signedInOver(latest, before, after, began);
        }
        let session = latest;
        for (const from of [...tried.toReversed(), before]) {
          session = rebased(session, from, after);
        }
        return session;
      },
    });
    yield* sessions.write(site.id, account, next, {
      fresh: signIn && Option.isNone(stored),
      keys: storageKeys(site),
      signedIn: signIn,
    });
    if (signIn) {
      countSignIn(site.id, account);
    }
    return next;
  });

/**
 * Saves what a call changed in a session onto what is stored now (see `rebased`): calls that
 * overlap each other or a renewal do not write their old snapshots over newer sessions. `tried`
 * are this call's own saves since `before` that failed, oldest first: one whose answer was lost may
 * be what is stored, and then it is this call's to replace, not somebody else's newer session.
 */
export const saveChanges = (
  site: Site,
  account: string,
  before: Saved,
  after: Saved,
  tried: readonly Saved[] = []
) =>
  persist(site, account, before, after, false, tried).pipe(
    withSessionLock(site.id, account)
  );

/**
 * A save for work whose answer is already here: one that fails goes to the log, and the answer
 * stands. Whether it was saved.
 */
export const savedOrLogged = <R>(save: Effect.Effect<Saved, StoreFailed, R>) =>
  save.pipe(
    Effect.as(true),
    Effect.catchTag("StoreFailed", ({ reason }) =>
      Effect.logWarning(
        `the session was not saved after the call: ${reason}`
      ).pipe(Effect.as(false))
    )
  );

/**
 * Saves on the way what a page call was given by then. A site can replace a cookie as its page loads or
 * hands out a token, and the old one is spent: a call cut off after that would take the new one with
 * it. `early` takes what was saved, for the save at the end.
 */
export const keepOnTheWay = (
  tab: Tab,
  site: Site,
  account: string,
  before: Saved,
  now: Saved | undefined,
  early: Saved[]
) =>
  Effect.gen(function* keeping() {
    if (now === undefined || !differs(early.at(-1) ?? before, now)) {
      return;
    }
    // A page that asks to sign in, or can't be looked at, leaves nothing worth keeping.
    const away = yield* asksToSignIn(tab, site).pipe(
      Effect.orElseSucceed(() => true)
    );
    if (away) {
      return;
    }
    const tried = [...early];
    // Noted first: a save whose answer is lost may have been made.
    early.push(now);
    yield* savedOrLogged(saveChanges(site, account, before, now, tried));
  });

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

/** What a sign-in leaves behind besides its session. */
interface SignedIn {
  readonly finished?: SignInFinished | undefined;
  /** When it ends, for a sign-in the site's login pages do not hold. */
  readonly endsAt?: string | undefined;
  /** The kept sign-in this session comes from: one discarded or replaced meanwhile connects nothing. */
  readonly kept?: string;
}

const OUTDATED = "The account changed during sign-in.";

/** Whether a session was not saved since the account, or its kept sign-in, is another one by now. */
export const isOutdated = ({ reason }: SiteUnavailable) => reason === OUTDATED;

/** Checks and renewals can outlive their account. A new start takes the same lock. */
const saveIfCurrent = (
  site: Site,
  rec: Account,
  before: Saved,
  saved: Saved,
  signedIn?: SignedIn
) =>
  Effect.gen(function* finish() {
    // What the site confirmed goes by the kept sign-in's id: the account may have been checked or
    // marked since that check began. Not over a sign-in the person has open now.
    const current =
      signedIn?.kept === undefined
        ? yield* ownRecord(rec, "save")
        : (yield* findAccount(rec.site, rec.account)).pipe(
            Option.filter((found) => !activeSignIn(found))
          );
    const sessions = yield* Sessions;
    const still =
      signedIn?.kept === undefined ||
      Option.exists(
        yield* sessions.readUnconfirmed(site.id, rec.account),
        ({ id }) => id === signedIn.kept
      );
    if (Option.isNone(current) || !still) {
      return yield* new SiteUnavailable({
        site: site.id,
        reason: OUTDATED,
      });
    }
    const next = yield* persist(
      site,
      rec.account,
      before,
      saved,
      signedIn !== undefined
    );
    if (signedIn !== undefined) {
      forgetTokens(site.id, rec.account);
      // Any sign-in ends the one that was kept. A tab's result and a check's end are told anyway.
      yield* noteKept(
        rec,
        Option.none(),
        signedIn.finished !== undefined || signedIn.kept !== undefined
      );
      const owner = signedIn.kept === undefined ? rec : current.value;
      yield* markConnected(owner, {
        expected: current.value,
        finished: signedIn.finished,
        endsAt: signedIn.endsAt,
      });
    }
    return next;
  }).pipe(withSessionLock(site.id, rec.account));

export const finishSignIn = (
  site: Site,
  rec: Account,
  before: Saved,
  saved: Saved,
  signedIn: SignedIn = {}
) => saveIfCurrent(site, rec, before, saved, signedIn);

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
        const renewal = renewalWindow(site);
        yield* vaultSignIn(tab, site, rec.account, login, turn, renewal);
        const pace = yield* Pace;
        const captured = yield* capture(
          tab,
          base,
          site,
          "sign-in",
          pace.turn(site.id, rec.account, turn.gapMs, turn.mostWaitMs),
          renewal
        );
        return signedInHere(site, base, captured);
      })
    );
    return yield* finishSignIn(site, rec, before, saved);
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
    const checked = yield* checkSession(site, rec, saved, turn);
    if (!checked.value) {
      return yield* needsPerson(site, rec.account, "signed_out");
    }
    yield* renewalWorked(rec);
    const sessions = yield* Sessions;
    const after = yield* sessions.read(site.id, rec.account);
    return Option.getOrElse(after, () => saved);
  });
