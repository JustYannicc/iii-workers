// A sign-in the person brings from a browser of their own. Its cookies are tried once, in a private
// tab, against the site's own check. After a yes they wait in this process's memory alone for the
// person to say that the account is theirs, ten minutes at most. Until then nothing of the account is
// touched: not its record, not its session, not a sign-in it has open in a tab. No job ever looks at
// a waiting one.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { asUnavailable, now, routeOf, siteFor, turnOf } from "./account-of.ts";
import { TAB_MS } from "./accounts.ts";
import { siteCookies } from "./brought-cookies.ts";
import { capture } from "./capture.ts";
import { connectWith } from "./check-unconfirmed.ts";
import {
  bringSignIn,
  confirmBrought,
  dropBrought,
  NotAllowed,
} from "./contracts.ts";
import type { Site, Why } from "./contracts.ts";
import { noteExpiry } from "./expiry.ts";
import { openTab } from "./gate.ts";
import { nameOn } from "./named.ts";
import { atOrigin } from "./origin.ts";
import { isManager } from "./owners.ts";
import { Pace } from "./pace.ts";
import { newAttempt } from "./records.ts";
import { hostsKey, hostsOf } from "./rules.ts";
import { restore } from "./session.ts";
import { settings } from "./settings.ts";
import { beginSignIn, putBack } from "./sign-in-attempt.ts";
import { signInsOf } from "./sign-in-count.ts";
import { SignInResults } from "./sign-in-results.ts";
import { Sessions } from "./store.ts";
import type { Saved } from "./store.ts";
import { verdictOf } from "./verdict.ts";

/** How long a brought sign-in waits for the person's yes. */
const WAITS_MS = 10 * 60_000;

/** One that waits for its yes. */
interface Waiting {
  readonly account: string;
  /** The origin it was tried on. */
  readonly origin: string | undefined;
  readonly session: Saved;
  /** How often the account was signed in when the person was asked: their yes is about that one. */
  readonly signIns: number;
  readonly site: string;
  readonly until: number;
}
const waiting = new Map<string, Waiting>();

const onlyManagers = (site: string) =>
  Effect.gen(function* managers() {
    if (!(yield* isManager)) {
      return yield* new NotAllowed({
        reason:
          "a sign-in from the person's own browser is brought only by an account manager (Connect, for the person on its page)",
        site,
      });
    }
  });

/** The site's own check on the brought cookies: one visit in a tab nobody watches, asked once. */
const tryOnce = (site: Site, account: string, session: Saved) =>
  Effect.gen(function* trying() {
    const turn = turnOf(site, yield* settings.get);
    const pace = yield* Pace;
    const take = pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
    const tab = yield* openTab(site, account, {
      ttlMs: TAB_MS,
      visible: false,
    });
    yield* restore(tab, session, take, site);
    const verdict = yield* verdictOf(tab, site, account, turn);
    if (verdict.answer !== "yes") {
      return { why: verdict.reason.why };
    }
    // Before the tab goes to the site's other pages for their cookies.
    const name = yield* nameOn(tab, site);
    const kept = yield* capture(
      tab,
      session,
      site,
      "sign-in",
      take,
      verdict.renewal
    );
    return {
      session: name === undefined ? kept : { ...kept, signed_in_as: name },
    };
  }).pipe(Effect.scoped);

/** Whose the account was until now, as far as the names the site gave say. */
const whoseBefore = (
  stored: Option.Option<Saved>,
  name: string | undefined
) => {
  if (Option.isNone(stored)) {
    return "new" as const;
  }
  const was = stored.value.signed_in_as;
  if (was === undefined || name === undefined) {
    return "unknown" as const;
  }
  return was === name ? ("same" as const) : ("other" as const);
};

/** Keeps it for its yes, in the place of one brought before for the same account. */
const hold = (asks: Waiting) =>
  Effect.gen(function* holding() {
    for (const [id, { account, site }] of waiting) {
      if (account === asks.account && site === asks.site) {
        waiting.delete(id);
      }
    }
    const id = randomUUID();
    waiting.set(id, asks);
    // A live session: gone from memory when its time is up, though nobody asks.
    yield* Effect.sleep(WAITS_MS).pipe(
      Effect.andThen(
        Effect.sync(() => {
          waiting.delete(id);
        })
      ),
      Effect.forkDetach
    );
    return id;
  });

/** Takes the one that waits under `id` for exactly this account: once, and not after its time. */
const taken = (
  id: string,
  { account, site }: Pick<Waiting, "account" | "site">
) =>
  Effect.gen(function* taking() {
    const asks = waiting.get(id);
    if (asks?.account !== account || asks.site !== site) {
      return;
    }
    waiting.delete(id);
    return asks.until > (yield* Clock.currentTimeMillis) ? asks : undefined;
  });

export const bringSignInLive = implement(
  bringSignIn,
  ({ account, secret_cookies: cookies, origin, site: id }) =>
    Effect.gen(function* handle() {
      const log = yield* EvlogLogger;
      log.set({ web: { account, site: id } });
      const registered = yield* siteFor(id, "account");
      yield* onlyManagers(id);
      const site = yield* atOrigin(registered, origin);
      yield* routeOf(site, account, yield* settings.get);
      const nowMs = yield* Clock.currentTimeMillis;
      const { ignored, own } = siteCookies(site, cookies, nowMs);
      const refused = (why: "no_cookies" | Why) => {
        log.set({ web: { ignored, refused: why, used: own.length } });
        return { ignored, outcome: "refused" as const, why };
      };
      if (own.length === 0) {
        return refused("no_cookies");
      }
      const tried = yield* tryOnce(site, account, {
        cookies: own,
        hosts: hostsOf(site),
        saved_at: yield* now,
        storage: {},
      }).pipe(
        Effect.catchTag("TooFast", () =>
          Effect.succeed({ why: "sign_in_unavailable" as const })
        )
      );
      if ("why" in tried) {
        return refused(tried.why);
      }
      const { session } = tried;
      const name = session.signed_in_as;
      const signIns = signInsOf(id, account);
      const before = whoseBefore(
        yield* (yield* Sessions).read(id, account),
        name
      );
      const until = (yield* Clock.currentTimeMillis) + WAITS_MS;
      const signIn = yield* hold({
        account,
        origin,
        session,
        signIns,
        site: id,
        until,
      });
      log.set({ web: { before, ignored, used: own.length } });
      const asked = {
        before,
        expires_at: new Date(until).toISOString(),
        ignored,
        outcome: "ask" as const,
        sign_in_id: signIn,
      };
      return name === undefined ? asked : { ...asked, name };
    }).pipe(
      Effect.catchTags({
        BrowserFailed: (e) => Effect.fail(asUnavailable(id)(e)),
        StoreFailed: (e) => Effect.fail(asUnavailable(id)(e)),
      })
    )
);

/**
 * Connects the account with it, as any other sign-in does: one open in a tab is replaced. False, with
 * the account as it was, when it was signed in or removed since the person was asked.
 */
const connect = (
  site: Site,
  { account, session, signIns }: Waiting,
  opening: string | undefined
) => {
  const { attempt, finished } = newAttempt();
  return Effect.gen(function* connecting() {
    const { before, rec } = yield* beginSignIn(
      site,
      account,
      true,
      undefined,
      attempt,
      opening
    );
    // Looked at once this sign-in is the account's own: no other can finish from here on.
    if (signInsOf(site.id, account) !== signIns) {
      yield* putBack(rec, before, undefined);
      return false;
    }
    const saved = yield* connectWith(site, rec, session, {
      finished: (yield* SignInResults).finish(attempt),
    }).pipe(Effect.tapError(() => putBack(rec, before, undefined)));
    yield* noteExpiry(site, saved);
    return true;
  }).pipe(Effect.ensuring(finished));
};

export const confirmBroughtLive = implement(
  confirmBrought,
  ({ account, opening_id: opening, sign_in: signIn, site: id }) =>
    Effect.gen(function* handle() {
      const log = yield* EvlogLogger;
      log.set({ web: { account, site: id } });
      const registered = yield* siteFor(id, "account");
      yield* onlyManagers(id);
      const asks = yield* taken(signIn, { account, site: id });
      const site = yield* atOrigin(registered, asks?.origin);
      // Never to a host the description came to name after the site was asked.
      const fits =
        hostsKey(asks?.session.hosts ?? []) === hostsKey(hostsOf(site));
      if (asks === undefined || !fits) {
        log.set({ web: { connected: false } });
        return { connected: false };
      }
      const connected = yield* connect(site, asks, opening);
      log.set({ web: { connected } });
      return { connected };
    }).pipe(
      Effect.catchTag("StoreFailed", (e) => Effect.fail(asUnavailable(id)(e)))
    )
);

export const dropBroughtLive = implement(
  dropBrought,
  ({ account, sign_in: signIn, site: id }) =>
    Effect.gen(function* handle() {
      const log = yield* EvlogLogger;
      log.set({ web: { account, site: id } });
      yield* siteFor(id, "account");
      yield* onlyManagers(id);
      const dropped =
        (yield* taken(signIn, { account, site: id })) !== undefined;
      log.set({ web: { dropped } });
      return { dropped };
    })
);
