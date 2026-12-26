// When a site turns a call away as signed out: one chance for its own pages to renew the
// session, then a check of a sign-in kept as not confirmed, then one sign-in from the
// vault where allowed, then the person. Never a loop.
import { Cause, Deferred, Effect, Option } from "effect";

import { refresh, renew } from "./accounts.ts";
import { checkOnLapse } from "./check-unconfirmed.ts";
import { NeedsPerson, SiteUnavailable } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import type { Account } from "./records.ts";
import { apiSignIn } from "./rules.ts";
import { Sessions } from "./store.ts";
import type { Saved } from "./store.ts";
import { forgetTokens, saidByHost } from "./tokens.ts";

/** Renewals under way, one per site, account and kind: callers that arrive meanwhile share it. */
const inFlight = new Map<string, Deferred.Deferred<Saved, unknown>>();

/**
 * Runs `make` once for `key` however many calls ask at the same time: the first runs it, the
 * others wait for its outcome. Ten calls signed out together make one sign-in, not ten.
 */
const shared = <E, R>(
  key: string,
  make: Effect.Effect<Saved, E, R>
): Effect.Effect<Saved, E, R> =>
  Effect.suspend(() => {
    const running = inFlight.get(key);
    if (running !== undefined) {
      // A leader interrupted from outside (its own call timed out) answers nobody: whoever
      // waited runs the renewal itself instead of ending interrupted.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one map holds every key's renewal; a key's callers share its maker, so its error type
      return Deferred.await(running as Deferred.Deferred<Saved, E>).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? shared(key, make)
            : Effect.failCause(cause)
        )
      );
    }
    const mine = Deferred.makeUnsafe<Saved, E>();
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one map holds every key's renewal; a key's callers share its maker, so its error type
    inFlight.set(key, mine as Deferred.Deferred<Saved, unknown>);
    // onExit runs on success, failure and interruption alike: whoever waits is always answered.
    return make.pipe(
      Effect.onExit((exit) =>
        Deferred.done(mine, exit).pipe(
          Effect.andThen(Effect.sync(() => inFlight.delete(key)))
        )
      )
    );
  });

/** Signed out, with nothing of the work done yet: only then is it renewed and run again. */
const isSignedOut = (e: unknown): e is NeedsPerson =>
  e instanceof NeedsPerson &&
  e.why === "signed_out" &&
  (e.acted === undefined || e.acted.length === 0);

/**
 * Runs the work once. When the site signed the account out: with `revisit`, the site's own
 * pages get one chance to renew the session (a silent sign-in, a rolling cookie) and the work
 * runs again; then a sign-in kept as not confirmed is checked, if there is one; then, if the vault
 * may sign it in, one sign-in and one more run. Never more.
 */
export const withRenewal = <A, E, R>(
  site: Site,
  rec: Account,
  saved: Saved,
  turn: { gapMs: number; mostWaitMs: number },
  work: (saved: Saved) => Effect.Effect<A, E, R>,
  revisit = false
) => {
  const fromVault = (failure: unknown) =>
    isSignedOut(failure) && rec.login !== undefined;
  // Per origin too: a renewal on one store's origin is no renewal of another's.
  const key = (kind: string) =>
    `${site.id}/${rec.account}/${site.origins[0]}/${kind}`;
  const viaVault = () =>
    shared(key("vault"), renew(site, rec, turn)).pipe(Effect.flatMap(on));
  // The session the work last ran on: anything newer in the store has not been tried yet.
  let tried = saved;
  const on = (session: Saved) =>
    Effect.suspend(() => {
      tried = session;
      return work(session);
    });
  // A call that started on a session another call has since renewed tries the newer one once
  // before renewing again: renewals that overlap a call are not repeated by it.
  const newer = Effect.gen(function* stored() {
    const sessions = yield* Sessions;
    const now = yield* sessions
      .read(site.id, rec.account)
      .pipe(Effect.orElseSucceed(() => Option.none<Saved>()));
    return now.pipe(Option.filter((s) => s.saved_at > tried.saved_at));
  });
  // A sign-in the person made that could not be confirmed, before the vault types a login. Only
  // once the check confirms it is it the account's session, and only then does the work use it.
  // Another call can have connected it while this one still tried the old session.
  const viaKept = <F>(failure: F) =>
    shared(
      key("kept"),
      checkOnLapse(site, rec).pipe(
        Effect.flatMap((kept) =>
          kept.answer === "yes"
            ? Effect.succeed(kept.saved)
            : newer.pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.fail(failure),
                    onSome: (session) => Effect.succeed(session),
                  })
                )
              )
        )
      )
    ).pipe(Effect.flatMap(on));
  // A signed-out answer spends the tokens held for this session: a retry fetches fresh ones.
  const forget = Effect.sync(() => {
    forgetTokens(site.id, rec.account);
  });
  const first = on(saved).pipe(
    Effect.catchIf(isSignedOut, (failure) =>
      forget
        .pipe(Effect.andThen(newer))
        .pipe(
          Effect.flatMap(
            Option.match({ onNone: () => Effect.fail(failure), onSome: on })
          )
        )
    )
  );
  if (!revisit) {
    return first.pipe(
      Effect.catchIf(isSignedOut, viaKept),
      Effect.catchIf(fromVault, viaVault)
    );
  }
  // Only a refusal of the repeated request contradicts a successful check.
  // A sign-out seen by refresh itself still goes to the vault or the person.
  const repeat = (checked: Saved) =>
    on(checked).pipe(
      Effect.mapError((failure) =>
        isSignedOut(failure) &&
        !saidByHost(failure) &&
        apiSignIn(site)?.signed_out !== undefined
          ? new SiteUnavailable({
              site: site.id,
              reason:
                "the site refused the request just after confirming the sign-in",
            })
          : failure
      )
    );
  return first.pipe(
    Effect.catchIf(isSignedOut, () =>
      shared(key("revisit"), refresh(site, rec, saved, turn)).pipe(
        Effect.flatMap(repeat)
      )
    ),
    Effect.catchIf(isSignedOut, viaKept),
    Effect.catchIf(fromVault, viaVault)
  );
};
