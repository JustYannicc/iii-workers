// Signing a web account in, from connect's Connections page or its /connect/start page: connect
// keeps the account waiting for its sign-in, and the worker that keeps web sessions opens a private
// tab in iii's Browser app, where the person signs in and presses Continue. Only a keeper is asked,
// and only what it answers by code reaches the person: web-sessions' own sentences (its `how` and
// `reason`) are never decoded (callees.ts), so connect says everything in its own words.
import { Effect, Option, Schema } from "effect";
import type { Types } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { accountFor, findService, suiteOf } from "./accounts.ts";
import { webCanSignIn, webContinue, webSignIn } from "./callees.ts";
import {
  WebNotReady,
  webCanSignInFn,
  webContinueFn,
  webSignInFn,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import { servedByKeeper } from "./web-keepers.ts";
import {
  keepWaitingWebAccount,
  takeBackWaitingWebAccount,
} from "./web-session-custody.ts";

/** A web service's site in web-sessions; any other kind of sign-in is not started here. */
const siteOf = (service: Service) =>
  service.auth.type === "web_session"
    ? Effect.succeed(service.auth.site)
    : Effect.fail(
        signInFailed(
          "not_set_up",
          say("web-sign-in.not-web", { suite: suiteNameOf(service) })
        )
      );

/** What web-sessions started, without its words: the state, and the tab to finish in. */
export interface WebStarted {
  readonly state: "connected" | "signing_in";
  readonly tab?: string;
  readonly expires_at?: string;
}

/**
 * Starts signing a web account in: only through a keeper, with the account kept waiting first (an
 * account already kept is left as it is) and taken back when web-sessions cannot start it.
 * Refuses in connect's words: `store` when the account could not be kept, `service` otherwise.
 */
export const startWebSignIn = Effect.fn("connect.startWebSignIn")(
  function* startWebSignIn(
    service: Service,
    site: string,
    account: string,
    /** Whether the person gave the name (`named` on a new account), rather than connect. */
    named: boolean
  ) {
    const suite = suiteNameOf(service);
    if (!(yield* servedByKeeper(webSignIn.id))) {
      return yield* signInFailed(
        "service",
        say("web-sign-in.no-keeper", { suite })
      );
    }
    const made = yield* keepWaitingWebAccount(service, site, account, named);
    if (Option.isNone(made.kept)) {
      return yield* signInFailed(
        "store",
        say("web-sign-in.not-kept", { suite, why: made.why })
      );
    }
    const started = yield* call(webSignIn, { account, site }).pipe(
      Effect.option
    );
    if (Option.isNone(started)) {
      if (made.created) {
        yield* takeBackWaitingWebAccount(made.kept.value);
      }
      return yield* signInFailed(
        "service",
        say("web-sign-in.not-started", { suite })
      );
    }
    const { expires_at: expiresAt, state, tab } = started.value;
    const log = yield* EvlogLogger;
    log.set({ connect: { web: { state } } });
    const answer: Types.Mutable<WebStarted> = { state };
    if (tab !== undefined) {
      answer.tab = tab;
    }
    if (expiresAt !== undefined) {
      answer.expires_at = expiresAt;
    }
    return answer;
  }
);

type NotReady = typeof WebNotReady.Type;

/** What each reason a sign-in cannot start is said as, by connect's code for it. */
const NOT_READY = new Map<NotReady, Said>([
  ["browser_unavailable", say("web-sign-in.why.browser-unavailable")],
  ["no_keeper", say("web-sign-in.why.no-keeper")],
  ["not_answered", say("web-sign-in.why.not-answered")],
  ["other", say("web-sign-in.why.other")],
  ["route_unavailable", say("web-sign-in.why.route-unavailable")],
  ["unknown_site", say("web-sign-in.why.unknown-site")],
]);

const isNotReady = Schema.is(WebNotReady);

/** Not ready, and why in connect's words; a code of web-sessions' connect does not know is `other`. */
const notReady = (why: string | undefined) => {
  const code: NotReady = isNotReady(why) ? why : "other";
  return {
    ready: false,
    reason: (NOT_READY.get(code) ?? say("web-sign-in.why.other")).text,
    why: code,
  };
};

export const webCanSignInLive = implement(webCanSignInFn, (input) =>
  Effect.gen(function* webCanSignInHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const site = yield* siteOf(service);
    log.set({ connect: { service: service.id, site } });
    if (!(yield* servedByKeeper(webCanSignIn.id))) {
      return notReady("no_keeper");
    }
    const answer = yield* call(webCanSignIn, { site }).pipe(Effect.option);
    if (Option.isNone(answer)) {
      return notReady("not_answered");
    }
    return answer.value.ready ? { ready: true } : notReady(answer.value.why);
  })
);

export const webSignInLive = implement(webSignInFn, (input) =>
  Effect.gen(function* webSignInHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const site = yield* siteOf(service);
    const account = yield* accountFor(suiteOf(service), input.account);
    log.set({ connect: { account, service: service.id, site } });
    // A name the caller gave is the person's: the account keeps it as chosen.
    return {
      account,
      ...(yield* startWebSignIn(
        service,
        site,
        account,
        input.account !== undefined
      )),
    };
  })
);

export const webContinueLive = implement(webContinueFn, (input) =>
  Effect.gen(function* webContinueHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const site = yield* siteOf(service);
    log.set({ connect: { account: input.account, service: service.id, site } });
    const suite = suiteNameOf(service);
    if (!(yield* servedByKeeper(webContinue.id))) {
      return yield* signInFailed(
        "service",
        say("web-sign-in.no-keeper", { suite })
      );
    }
    const { continued } = yield* call(webContinue, {
      account: input.account,
      site,
    }).pipe(
      Effect.mapError(() =>
        signInFailed("service", say("web-sign-in.not-continued", { suite }))
      )
    );
    log.set({ connect: { continued } });
    return { continued };
  })
);
