// Only a console click can replace the confirmation on an external link. The page receives
// the authorization URL once confirmed. The PKCE verifier and the exchange stay in SignIns.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { accountFor, publicUrl, suiteOf } from "./accounts.ts";
import { Attempts } from "./attempts.ts";
import { listedConsole } from "./consoles.ts";
import { hasConsentPage, signInTab } from "./contracts.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import { BegunOnPage, consented } from "./declared-gate.ts";
import { signInFailed } from "./failures.ts";
import { OAuth } from "./oauth.ts";
import { Operator } from "./operator.ts";
import { seeingOwn } from "./own-services.ts";
import { say } from "./said.ts";
import { StartedFrom } from "./sign-in-origin.ts";
import { reviewTab, signInPlan } from "./sign-in-plan.ts";
import { SignIns } from "./sign-in.ts";
import { findForStart } from "./start-service.ts";

export const signInTabLive = implement(signInTab, (input) =>
  Effect.gen(function* signInTabHandler() {
    const service = yield* findForStart(input.service);
    if (!hasConsentPage(service)) {
      return yield* signInFailed("not_set_up", say("sign-in.unavailable"));
    }
    const account = yield* accountFor(suiteOf(service), input.account);
    // The open dialog asks for the review by itself: only a confirmed call is a press.
    (yield* EvlogLogger).set({
      connect: {
        account,
        confirmed: input.confirm !== undefined,
        service: service.id,
      },
    });
    const base = yield* publicUrl;
    if (input.confirm === undefined) {
      const plan = yield* signInPlan(
        service,
        account,
        input.services,
        input.site,
        input.again,
        input.client_ref
      );
      return (yield* reviewTab(yield* OAuth, plan, account, base)).publicReview;
    }
    const from = listedConsole((yield* Operator).consoles, input.console);
    const { attempt, url } = yield* (yield* SignIns)
      .start(
        service,
        account,
        input.services,
        input.site,
        input.account !== undefined,
        base,
        input.again === true,
        consented(service, account, input.replace).pipe(
          Effect.provideService(DeclaredAttempts, yield* DeclaredAttempts)
        ),
        input.client_ref,
        input.confirm,
        input.left_out
      )
      .pipe(
        Effect.provideService(
          StartedFrom,
          from === undefined ? {} : { console: from }
        )
      );
    yield* (yield* Attempts).cameFrom(attempt, from);
    return { account, service: service.id, attempt, url };
  }).pipe(Effect.provideService(BegunOnPage, true), seeingOwn)
);
