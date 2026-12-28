// "Use the sign-in from your own browser" on connect's page, for a website that refuses a new one in
// iii's browser. The cookies pass through to web-sessions, which tries them once; nothing of them is
// kept, logged or answered here. No account is made, changed or ended before the person said that the
// one the site named is theirs; then it starts as any other sign-in does, and is connected at once.
import { Effect, Option } from "effect";
import type { Types } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { accountFor, accountsOf, findService, suiteOf } from "./accounts.ts";
import {
  webBringSignIn,
  webConfirmBrought,
  webDropBrought,
} from "./callees.ts";
import { ownSignInFn, ownSignInNoFn, ownSignInYesFn } from "./contracts.ts";
import type { OwnSignInWhy, Service } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";
import { findForStart, mayStart } from "./start-service.ts";
import { servedByKeeper } from "./web-keepers.ts";
import { appNamed, linkFor, websiteName } from "./web-links.ts";
import { readOnHint } from "./web-reconcile.ts";
import { siteOf, startWebSignIn } from "./web-sign-in.ts";

/** What web-sessions' reason comes to for the person; one connect does not know was no answer. */
const WHY = new Map<string, typeof OwnSignInWhy.Type>([
  ["captcha", "asks_more"],
  ["confirm_identity", "asks_more"],
  ["consent", "asks_more"],
  ["no_cookies", "no_cookies"],
  ["second_factor", "asks_more"],
  ["signed_out", "signed_out"],
]);

/** A site asked in a tab nobody watches, its other pages read for their cookies after a yes. */
const TRIED_WITHIN = "2 minutes";

/** Fails in connect's words where no worker that keeps web sessions can do this. */
const needsKeeper = (id: string, service: Service) =>
  Effect.gen(function* needs() {
    if (!(yield* servedByKeeper(id, true))) {
      return yield* signInFailed(
        "service",
        say("web-sign-in.no-keeper", { suite: suiteNameOf(service) })
      );
    }
  });

/**
 * The account it is for. Never the default for want of a name: a new account's sign-in would take
 * the place of the one that works.
 */
const accountOf = (
  service: Service,
  named: string | undefined,
  app: string | undefined
) =>
  Effect.gen(function* which() {
    const suite = suiteOf(service);
    // A website that belongs to an app is named after the app's account.
    if (named === undefined && app !== undefined) {
      return yield* websiteName(service, app);
    }
    if (named === undefined && (yield* accountsOf(suite)).length > 0) {
      return yield* signInFailed("service", say("web-sign-in.name-account"));
    }
    return yield* accountFor(suite, named);
  });

export const ownSignInLive = implement(ownSignInFn, (input) =>
  Effect.gen(function* ownSignIn() {
    const log = yield* EvlogLogger;
    const service = yield* findForStart(input.service);
    const site = yield* siteOf(service);
    yield* mayStart(service);
    yield* needsKeeper(webBringSignIn.id, service);
    const app = yield* appNamed(service, input.app_account);
    const account = yield* accountOf(service, input.account, app);
    // What the yes would refuse is said before the site is asked and the person after it.
    yield* linkFor(service, account, app);
    const request: Types.Mutable<typeof webBringSignIn.input.Type> = {
      account,
      secret_cookies: input.secret_cookies,
      site,
    };
    if (input.origin !== undefined) {
      request.origin = input.origin;
    }
    const brought = yield* call(webBringSignIn, request, {
      timeout: TRIED_WITHIN,
    }).pipe(
      Effect.mapError(() =>
        signInFailed(
          "service",
          say("web-sign-in.not-started", { suite: suiteNameOf(service) })
        )
      )
    );
    const said = { account, service: service.id, site };
    if (brought.outcome === "refused") {
      const why = WHY.get(brought.why) ?? "not_checked";
      log.set({ connect: { ...said, own: why } });
      return { outcome: "refused" as const, why };
    }
    log.set({ connect: { ...said, own: brought.before } });
    const asked = {
      account,
      before: brought.before,
      expires_at: brought.expires_at,
      outcome: "ask" as const,
      sign_in: brought.sign_in_id,
    };
    return brought.name === undefined
      ? asked
      : { ...asked, name: brought.name };
  })
);

/** What web-sessions said to the yes, once it did. */
interface Answered {
  connected?: boolean;
}

export const ownSignInYesLive = implement(ownSignInYesFn, (input) =>
  Effect.gen(function* ownSignInYes() {
    const log = yield* EvlogLogger;
    const service = yield* findForStart(input.service);
    const site = yield* siteOf(service);
    const { account, app_account: app, sign_in: signIn } = input;
    log.set({ connect: { account, service: service.id, site } });
    const answered: Answered = {};
    yield* startWebSignIn(
      service,
      site,
      account,
      input.named === true,
      true,
      app === undefined ? {} : { app_account: app },
      {
        id: webConfirmBrought.id,
        start: ({ account: named, opening_id: opening }) =>
          call(
            webConfirmBrought,
            opening === undefined
              ? { account: named, sign_in: signIn, site }
              : { account: named, opening_id: opening, sign_in: signIn, site }
          ).pipe(
            Effect.map(({ connected }) => {
              answered.connected = connected;
              return connected
                ? Option.some({ state: "connected" as const })
                : Option.none();
            }),
            Effect.orElseSucceed(() => Option.none())
          ),
      }
    ).pipe(
      // One that no longer waited is an answer; without any, whether it connected is not known.
      Effect.catchTag("SignInFailed", (failure) =>
        answered.connected === false ? Effect.void : Effect.fail(failure)
      )
    );
    log.set({ connect: { connected: answered.connected } });
    // The page reads the account as soon as this answers.
    yield* readOnHint(site);
    return { connected: answered.connected === true };
  })
);

export const ownSignInNoLive = implement(ownSignInNoFn, (input) =>
  Effect.gen(function* ownSignInNo() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const site = yield* siteOf(service);
    const { account, sign_in: signIn } = input;
    log.set({ connect: { account, service: service.id, site } });
    yield* needsKeeper(webDropBrought.id, service);
    return yield* call(webDropBrought, {
      account,
      sign_in: signIn,
      site,
    }).pipe(
      Effect.mapError(() =>
        signInFailed(
          "service",
          say("web-sign-in.not-discarded", { suite: suiteNameOf(service) })
        )
      )
    );
  })
);
