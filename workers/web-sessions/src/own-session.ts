// The session an account had before a sign-in that could not be confirmed. It can still work: an
// account needs its person after one captcha too. So it is tried before the person hears that they
// have to sign in again.
import { Effect, Option } from "effect";
import { sayingChanges } from "iii-effect";

import { markConnected, ownRecord, turnOf } from "./account-of.ts";
import { checkSession } from "./accounts.ts";
import { isBusy } from "./app-check.ts";
import type { Site, Why } from "./contracts.ts";
import { endStill, lastEnd, loginExtended } from "./expiry.ts";
import { atSignedIn } from "./origin.ts";
import type { Account } from "./records.ts";
import { withSessionLock } from "./session-lock.ts";
import { settings } from "./settings.ts";
import { Sessions } from "./store.ts";

/** Why the session is over, as the account's record says it. */
interface Over {
  readonly works: false;
  readonly why: Why;
  readonly fix?: string | undefined;
  readonly status?: number | undefined;
}

const over = (site: Site, why: Why): Over & { readonly site: Site } => ({
  site,
  why,
  works: false,
});

/**
 * Whether nothing answered for the session: the browser, its route or a store, or a site that was
 * busy or gave nothing to read. That says nothing of the session, which is asked about again.
 */
export const isUnanswered = ({ status, why }: Pick<Over, "status" | "why">) =>
  why === "sign_in_unavailable" ||
  (why === "check_refused" && (status === undefined || isBusy(status)));

/** Puts the account's own session to the site's test, and marks the account connected on a yes. */
export const checkOwn = (registered: Site, rec: Account) =>
  Effect.gen(function* own() {
    const sessions = yield* Sessions;
    const stored = yield* sessions.read(registered.id, rec.account);
    if (Option.isNone(stored)) {
      return over(registered, "never_signed_in");
    }
    // Checked where it was signed in: a site whose origins sign in on their own is checked on the
    // first of them the session holds.
    const site = atSignedIn(registered, stored.value);
    const turn = turnOf(site, yield* settings.get);
    const { saved, value } = yield* checkSession(site, rec, stored.value, turn);
    if (!value) {
      return over(site, "signed_out");
    }
    // A check that brought no newer token leaves the sign-in ending when it said it would. One that
    // did can be the last, when the login behind it was not extended, and a login seen to go on
    // after all takes that back.
    const endsAt =
      lastEnd(site, saved) ??
      (loginExtended(site, stored.value, saved)
        ? undefined
        : endStill(site, saved, rec.ends_at));
    yield* ownRecord(rec, "save").pipe(
      Effect.flatMap((current) =>
        markConnected(rec, {
          check: true,
          endsAt,
          // A call that took the end back meanwhile changed nothing this check asks about.
          expected: Option.getOrElse(current, () => rec),
        })
      ),
      withSessionLock(rec.site, rec.account)
    );
    return { saved, site, works: true as const };
  });

/** The same for an account whose kept sign-in is gone or unsure: whatever goes wrong is a no. */
export const ownSession = (registered: Site, rec: Account) =>
  checkOwn(registered, rec).pipe(
    // Swallowed on purpose: the reason goes on the account's record.
    Effect.catchTag("NeedsPerson", ({ check_status: status, fix, why }) =>
      Effect.succeed<Over>({ fix, status, why, works: false })
    ),
    sayingChanges(`the older session of ${rec.site}/${rec.account}`, {
      say: "kind",
    }),
    // No answer from the site, the browser or a store says nothing of the session.
    Effect.catch(() =>
      Effect.succeed<Over>({ why: "sign_in_unavailable", works: false })
    )
  );
