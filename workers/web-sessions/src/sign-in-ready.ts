// Before and during a sign-in by the person, for an account manager's page (Connect's row): whether
// a sign-in can start now, and pressing Continue on the tab that waits for it.
//
// A sign-in can start when the site is described to web-sessions, the route it needs (if any) is
// the account's, and the browser answers with a Chromium to run. Each "no" carries its reason in
// words, so a row says what is missing instead of offering a sign-in that fails.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { canSignIn, continueSignIn } from "./account-contracts.ts";
import { siteFor } from "./account-of.ts";
import type { BrowserFailed } from "./browser.ts";
import type { UnknownSite } from "./contracts.ts";
import { browserAnswers, tabRoute } from "./gate.ts";
import { atOrigin } from "./origin.ts";
import { isManager } from "./owners.ts";

/** The sign-in tabs that wait for their person, by site and account: what Continue presses. */
const waiting = new Map<string, Effect.Effect<boolean, BrowserFailed>>();

const keyOf = (site: string, account: string) => `${site}/${account}`;

/** A sign-in tab waits for its person: Continue presses `confirm` while the tab's scope is open. */
export const waitsForPerson = (
  site: string,
  account: string,
  confirm: Effect.Effect<boolean, BrowserFailed>
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      waiting.set(keyOf(site, account), confirm);
    }),
    () =>
      Effect.sync(() => {
        // Undo can reopen the same account before the previous tab finishes closing.
        const key = keyOf(site, account);
        if (waiting.get(key) === confirm) {
          waiting.delete(key);
        }
      })
  );

export const canSignInLive = implement(
  canSignIn,
  ({ account, origin, site: id }) =>
    Effect.gen(function* ready() {
      const log = yield* EvlogLogger;
      log.set({ web: { site: id } });
      const site = yield* siteFor(id, "account").pipe(
        Effect.map(Option.some),
        Effect.catchTag("UnknownSite", (unknown: UnknownSite) =>
          // Only an account manager learns that a site is unknown: anyone else is refused, as for
          // every call on a site it does not own.
          isManager.pipe(
            Effect.flatMap((manager) =>
              manager ? Effect.succeed(Option.none()) : Effect.fail(unknown)
            )
          )
        )
      );
      if (Option.isNone(site)) {
        log.set({ web: { ready: "unknown_site" } });
        return {
          ready: false,
          reason: `${id} is not described to web-sessions yet: the worker that serves it has not registered it`,
          why: "unknown_site" as const,
        };
      }
      // An origin the site does not list is refused, as the sign-in itself would refuse it.
      yield* atOrigin(site.value, origin);
      // The route as a tab takes it: refused too when the browser here takes no proxy per tab.
      const routed = yield* tabRoute(site.value, account ?? "").pipe(
        Effect.as(undefined),
        Effect.catchTag("RouteUnavailable", (refused) =>
          Effect.succeed(refused)
        )
      );
      if (routed !== undefined) {
        const state = routed.state ?? "down";
        log.set({ web: { ready: "route_unavailable", route_state: state } });
        const answer = {
          ready: false,
          reason: routed.message,
          route_state: state,
          why: "route_unavailable" as const,
        };
        return routed.egress === undefined
          ? answer
          : { ...answer, route: routed.egress };
      }
      if (!(yield* browserAnswers)) {
        log.set({ web: { ready: "browser_unavailable" } });
        return {
          ready: false,
          reason:
            "iii's browser does not answer, or has no Chromium to run: the sign-in tab cannot open",
          why: "browser_unavailable" as const,
        };
      }
      log.set({ web: { ready: "ready" } });
      return { ready: true };
    })
);

export const continueSignInLive = implement(
  continueSignIn,
  ({ account, site: id }) =>
    Effect.gen(function* pressContinue() {
      const log = yield* EvlogLogger;
      log.set({ web: { account, site: id } });
      yield* siteFor(id, "account");
      const confirm = waiting.get(keyOf(id, account));
      if (confirm === undefined) {
        log.set({ web: { continued: false } });
        return { continued: false };
      }
      const continued = yield* confirm.pipe(Effect.orElseSucceed(() => false));
      log.set({ web: { continued } });
      return { continued };
    })
);
