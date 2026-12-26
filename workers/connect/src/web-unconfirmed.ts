// A sign-in the site could not confirm, kept by the worker that keeps web sessions: checking it
// again and discarding it, from the account's row on connect's page. Only a keeper is asked, and
// only its codes are read. The site's accounts are read again before the page hears back, so its
// row is right whether or not an event came.
import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { findService } from "./accounts.ts";
import { webCheck, webDiscard } from "./callees.ts";
import { webCheckFn, webDiscardFn } from "./contracts.ts";
import type { AccountAt } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";
import { servedByKeeper } from "./web-keepers.ts";
import { readOnHint } from "./web-reconcile.ts";
import { siteOf } from "./web-sign-in.ts";

/** The site an account's kept sign-in is on, once a keeper serves `functionId`; else `refused`. */
const kept = (
  input: typeof AccountAt.Type,
  functionId: string,
  refused: "web-sign-in.not-checked" | "web-sign-in.not-discarded"
) =>
  Effect.gen(function* find() {
    const service = yield* findService(input.service);
    const site = yield* siteOf(service);
    const { account } = input;
    (yield* EvlogLogger).set({
      connect: { account, service: service.id, site },
    });
    const suite = suiteNameOf(service);
    const no = signInFailed("service", say(refused, { suite }));
    // A web-sessions from before kept sign-ins has no discard: the page says so and goes on.
    if (!(yield* servedByKeeper(functionId))) {
      return yield* no;
    }
    return { at: { account, site }, no };
  });

export const webCheckLive = implement(webCheckFn, (input) =>
  Effect.gen(function* webCheckHandler() {
    const { at, no } = yield* kept(
      input,
      webCheck.id,
      "web-sign-in.not-checked"
    );
    // A check opens the site in a tab, at a person's pace.
    const outcome = yield* call(
      webCheck,
      { ...at, kept: true },
      { timeout: "2 minutes" }
    ).pipe(
      Effect.map(({ kept_check: check, state, why }) => {
        // Another press started it, and this one started nothing.
        if (check === "running") {
          return { state: "still_checking" } as const;
        }
        if (state === "connected" && check === "dropped") {
          return { state: "dropped" } as const;
        }
        // The account works as before, and that says nothing of the sign-in that was checked.
        if (state === "connected" && check === "unclear") {
          return { state: "not_confirmed" } as const;
        }
        // Another sign-in of the account waits in its tab: nothing was checked.
        if (state === "connected" || state === "signing_in") {
          return { state } as const;
        }
        return {
          state:
            why === "not_confirmed"
              ? ("not_confirmed" as const)
              : ("needs_sign_in" as const),
        };
      }),
      Effect.catchTag("TooFast", ({ retry_after_ms: left }) =>
        Effect.succeed({
          retry_after_s: Math.ceil(left / 1000),
          state: "too_soon" as const,
        })
      ),
      Effect.catchTag("CallFailed", ({ code }) =>
        // web-sessions goes on with it, and its list says when it is done.
        code === "TIMEOUT"
          ? Effect.succeed({ state: "still_checking" as const })
          : Effect.fail(no)
      )
    );
    (yield* EvlogLogger).set({ connect: { checked: outcome.state } });
    yield* readOnHint(at.site);
    return outcome;
  })
);

export const webDiscardLive = implement(webDiscardFn, (input) =>
  Effect.gen(function* webDiscardHandler() {
    const { at, no } = yield* kept(
      input,
      webDiscard.id,
      "web-sign-in.not-discarded"
    );
    // It tries an older session of the account in a tab, as a check does.
    const { discarded } = yield* call(webDiscard, at, {
      timeout: "2 minutes",
    }).pipe(Effect.mapError(() => no));
    (yield* EvlogLogger).set({ connect: { discarded } });
    yield* readOnHint(at.site);
    return { discarded };
  })
);
