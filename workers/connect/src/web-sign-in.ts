// Signing a web account in, from connect's Connections page or its /connect/start page: connect
// keeps the account waiting for its sign-in, and the worker that keeps web sessions opens a private
// tab in iii's Browser app, where the person signs in. Only a keeper is asked,
// and only what it answers by code reaches the person: web-sessions' own sentences (its `how` and
// `reason`) are never decoded (callees.ts), so connect says everything in its own words.
import { isDeepStrictEqual } from "node:util";

import { Context, Effect, Exit, Layer, Option, Schema } from "effect";
import type { Types } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  accountIdOf,
  findService,
  modifyAccount,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { Attempts } from "./attempts.ts";
import type { webAccountsList } from "./callees.ts";
import {
  tailscaleConfigurationId,
  webCanSignIn,
  webContinue,
  webSignIn,
} from "./callees.ts";
import {
  WebNotReady,
  WebRouteState,
  webCanSignInFn,
  webContinueFn,
  webSignInFn,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import { mayStart, notYet, findForStart } from "./start-service.ts";
import { noteStart } from "./web-cancelling.ts";
import { askListing, homesOf, keeperLists } from "./web-homes.ts";
import { servedByKeeper } from "./web-keepers.ts";
import {
  appChoices,
  appNamed,
  changingLinks,
  linkFor,
  websiteName,
} from "./web-links.ts";
import { keepOpened, startedAgain } from "./web-open.ts";
import type { WebOpen } from "./web-open.ts";
import type { WebOpening } from "./web-openings.ts";
import { readOnHint } from "./web-reconcile.ts";
import {
  keepWaitingWebAccount,
  takeBackWaitingWebAccount,
} from "./web-session-custody.ts";
import { awaitSignIn } from "./web-waits.ts";

/** A web service's site in web-sessions; any other kind of sign-in is not started here. */
export const siteOf = (service: Service) =>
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
  readonly attempt: string;
  /** The open sign-in, as the account keeps it. */
  readonly sign_in?: string;
  readonly state: "connected" | "signing_in";
  readonly tab?: string;
  readonly expires_at?: string;
}

/** The sign-in web-sessions just opened, as the account keeps it. */
const openOf = (
  { expires_at: until, sign_in_id: id, tab }: typeof webSignIn.output.Type,
  attempt: string
): WebOpen => {
  const open: Types.Mutable<WebOpen> = { id: id ?? attempt };
  if (tab !== undefined) {
    open.tab = tab;
  }
  if (until !== undefined) {
    open.until = until;
  }
  return open;
};

/** What the page is told of it: the sign-in by the id the account keeps, which Cancel ends. */
const answerOf = (
  started: typeof webSignIn.output.Type,
  attempt: string
): Omit<WebStarted, "attempt"> => {
  const { expires_at: expiresAt, state, tab } = started;
  const answer: Types.Mutable<Omit<WebStarted, "attempt">> = { state };
  if (state === "signing_in") {
    answer.sign_in = openOf(started, attempt).id;
  }
  if (tab !== undefined) {
    answer.tab = tab;
  }
  if (expiresAt !== undefined) {
    answer.expires_at = expiresAt;
  }
  return answer;
};

// Another tab can finish while this one opens. Only this tab's result
// ends its wait. Older keepers report only the account's check time.
const waitForWebsite = Effect.fnUntraced(function* waitForWebsite(
  kept: AccountRecord,
  opening: WebOpening,
  started: typeof webSignIn.output.Type,
  attempt: string
) {
  const { sign_in_id: id } = started;
  if (
    started.state !== "signing_in" ||
    (id !== undefined && opening.results.has(id))
  ) {
    return;
  }
  awaitSignIn({
    account_id: opening.accountId,
    tab: id,
    web_checked_at: kept.web_checked_at,
  });
  yield* keepOpened(kept, openOf(started, attempt), attempt).pipe(
    opening.withResult
  );
  if (kept.status === "connected") {
    yield* modifyAccount(kept, (current) =>
      current.account_id === opening.accountId &&
      current.status === "connected" &&
      (id === undefined
        ? current.web_checked_at === kept.web_checked_at
        : !opening.results.has(id))
        ? Option.some({ ...current, web_pending: id ?? (true as const) })
        : Option.none()
    ).pipe(opening.withResult);
  }
});

/** Whether the person can finish it in a tab, as an account linked to an app's has to be. */
const waitsInTab = ({ state, tab }: typeof webSignIn.output.Type) =>
  state === "signing_in" && tab !== undefined;

/** Another way a sign-in starts at web-sessions than its tab, with no tab of its own. */
export interface OtherStart<R> {
  /** The function web-sessions serves it by. */
  readonly id: string;
  /** What web-sessions started; none when it did not. */
  readonly start: (request: {
    readonly account: string;
    readonly opening_id?: string;
    readonly origin?: string;
    readonly site: string;
  }) => Effect.Effect<Option.Option<typeof webSignIn.output.Type>, never, R>;
}

const openWebsite = <R = never>(
  site: string,
  account: string,
  again: boolean,
  openingId: string | undefined,
  origin: string | undefined,
  other: OtherStart<R> | undefined
) => {
  const request: Types.Mutable<typeof webSignIn.input.Type> = {
    account,
    site,
  };
  if (openingId !== undefined) {
    request.opening_id = openingId;
  }
  if (origin !== undefined) {
    request.origin = origin;
  }
  if (other !== undefined) {
    return other.start(request);
  }
  if (again) {
    request.again = true;
  }
  return call(webSignIn, request).pipe(Effect.option);
};

/**
 * Starts signing a web account in: only through a keeper, with the account kept waiting first (an
 * account already kept is left as it is) and taken back when web-sessions cannot start it.
 * Refuses in connect's words: `store` when the account could not be kept, `service` otherwise.
 */
export const startWebSignIn = Effect.fn("connect.startWebSignIn")(
  function* startWebSignIn<R = never>(
    service: Service,
    site: string,
    requested: string,
    /** Whether the person gave the name (`named` on a new account), rather than connect. */
    named: boolean,
    again: boolean,
    choice: { readonly origin?: string; readonly app_account?: string } = {},
    other?: OtherStart<R>
  ) {
    yield* mayStart(service);
    const suite = suiteNameOf(service);
    const serves =
      other === undefined
        ? servedByKeeper(webSignIn.id)
        : servedByKeeper(other.id, true);
    if (!(yield* serves)) {
      return yield* signInFailed(
        "service",
        say("web-sign-in.no-keeper", { suite })
      );
    }
    const { origin, app_account: appName } = choice;
    const chosen = yield* appNamed(service, appName);
    if (
      origin !== undefined &&
      !(yield* homesOf(site, keeperLists, askListing)).homes.includes(origin)
    ) {
      return yield* signInFailed(
        "service",
        say("web-sign-in.unknown-home", { suite })
      );
    }
    const account =
      chosen !== undefined && !named
        ? yield* websiteName(service, chosen)
        : requested;
    const app = yield* linkFor(service, account, chosen);
    const attempt = crypto.randomUUID();
    const made = yield* keepWaitingWebAccount(
      service,
      site,
      account,
      named,
      app,
      attempt
    );
    if (Option.isNone(made.kept)) {
      return yield* signInFailed(
        "store",
        say("web-sign-in.not-kept", { suite, why: made.why })
      );
    }
    // Before anything opens: from here on, Cancel leaves an account that was here already.
    const kept = made.created
      ? made.kept.value
      : yield* startedAgain(made.kept.value);
    if (!isDeepStrictEqual(kept.web_app, app)) {
      return yield* signInFailed("service", say("web-sign-in.wrong-app"));
    }
    const accountId = yield* accountIdOf(kept);
    noteStart(accountId);
    const attempts = yield* Attempts;
    const opening = yield* attempts.opening(site, accountId, readOnHint(site));
    const started = yield* openWebsite(
      site,
      account,
      again,
      made.created ? attempt : undefined,
      origin,
      other
    );
    // An account linked to an app's is finished in a tab, or brought.
    const canGoOn = (answer: typeof webSignIn.output.Type) =>
      app === undefined || other !== undefined || waitsInTab(answer);
    const opened = started.pipe(Option.filter(canGoOn));
    if (Option.isNone(opened)) {
      if (made.created) {
        yield* takeBackWaitingWebAccount(made.kept.value, attempt);
      }
      return yield* signInFailed(
        "service",
        Option.isNone(started)
          ? say("web-sign-in.not-started", { suite })
          : say("web-sign-in.no-tab")
      );
    }
    const { expires_at: expiresAt, state } = opened.value;
    yield* waitForWebsite(kept, opening, opened.value, attempt);
    const log = yield* EvlogLogger;
    log.set({ connect: { web: { state } } });
    const progress = yield* attempts.web(
      service.id,
      opening,
      opened.value.sign_in_id,
      expiresAt,
      attempt
    );
    if (state === "connected") {
      yield* progress.done(account);
    }
    return {
      account,
      attempt: progress.id,
      ...answerOf(opened.value, attempt),
    };
  },
  Effect.scoped,
  changingLinks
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

type RouteState = typeof WebRouteState.Type;

/** What each reason a route is not up is said as, by connect's code for it. */
const ROUTE_NOT_UP = new Map<RouteState, Said>([
  ["browser_takes_no_proxy", say("web-sign-in.route.browser-takes-no-proxy")],
  ["down", say("web-sign-in.route.down")],
  ["elsewhere", say("web-sign-in.route.elsewhere")],
  ["exit_offline", say("web-sign-in.route.exit-offline")],
  ["no_tailscale", say("web-sign-in.route.no-tailscale")],
  ["not_set_up", say("web-sign-in.route.not-set-up")],
  ["starting", say("web-sign-in.route.starting")],
  ["unknown", say("web-sign-in.route.unknown")],
]);

const isRouteState = Schema.is(WebRouteState);

/** A route's name as the page may say it: a plain word or two the person chose, else nothing. */
const PLAIN_ROUTE = /^[a-z0-9][a-z0-9 _-]{0,31}$/iu;

/**
 * One part of a path that is no sentence. The page tells a person to copy the request of that name,
 * so nobody's description puts other words there, or sends them to a host that is not the site's.
 */
const PLAIN_PART = /^[A-Za-z0-9._~-]{1,64}$/u;

/** What web-sessions says of a route that is not up, as its answer carries it. */
interface RouteGiven {
  readonly route_state?: string;
  readonly route?: string;
}

/** Why a route is not up, as connect's code, and the route's name when the page may say it. */
interface RouteNotUp {
  readonly route_state?: RouteState;
  readonly route?: string;
}

/** Keep the route even when web-sessions reports a state connect does not know. */
const routeNotUp = (given: RouteGiven | undefined): RouteNotUp => {
  if (given?.route_state === undefined) {
    return {};
  }
  const state: RouteState = isRouteState(given.route_state)
    ? given.route_state
    : "unknown";
  if (given.route === undefined || !PLAIN_ROUTE.test(given.route)) {
    return { route_state: state };
  }
  return { route: given.route, route_state: state };
};

/** Not ready, and why in connect's words; a code of web-sessions' connect does not know is `other`. */
const notReady = (why: string | undefined, given?: RouteGiven) => {
  const code: NotReady = isNotReady(why) ? why : "other";
  const route = code === "route_unavailable" ? routeNotUp(given) : {};
  const said =
    route.route_state === undefined
      ? NOT_READY.get(code)
      : ROUTE_NOT_UP.get(route.route_state);
  return {
    ready: false,
    reason: (said ?? say("web-sign-in.why.other")).text,
    why: code,
    ...route,
  };
};

const readConfiguration = call(
  tailscaleConfigurationId,
  {},
  { timeout: "1 second" }
);

class TailscaleConfiguration extends Context.Service<
  TailscaleConfiguration,
  typeof readConfiguration
>()("connect/TailscaleConfiguration") {}

/** Share the id across rows. A failed read leaves the next row free to ask again. */
export const tailscaleConfigurationLayer = Layer.effect(
  TailscaleConfiguration,
  Effect.cachedWithTTL(readConfiguration, (exit) =>
    Exit.isSuccess(exit) ? "1 minute" : 0
  )
);

/** Whether a worker that keeps web sessions answers connect now: the same for every website. */
export const keeperServes = servedByKeeper(webCanSignIn.id);

/** How the readiness of a website is asked: directly for one, shared by every row and page for all. */
export interface WebAsks<E, R> {
  /** Whether a keeper answers connect whether a sign-in can start (keeperServes). */
  readonly serves: Effect.Effect<boolean, E, R>;
  /** Whether it answers what it lists (keeperLists). */
  readonly lists: Effect.Effect<boolean, E, R>;
  readonly site: (
    site: string
  ) => Effect.Effect<Option.Option<typeof webCanSignIn.output.Type>, never, R>;
  readonly listing: (
    site: string
  ) => Effect.Effect<
    Option.Option<typeof webAccountsList.output.Type>,
    never,
    R
  >;
}

const askedNow = {
  listing: (site: string) => askListing(site),
  lists: keeperLists,
  serves: keeperServes,
  site: (site: string) => call(webCanSignIn, { site }).pipe(Effect.option),
};

/** Whether a web account's sign-in can start now, as the page is told. */
export const webAnswer = <E, R>(service: Service, asks: WebAsks<E, R>) =>
  Effect.gen(function* answering() {
    const waiting = notYet(service);
    if (waiting !== undefined) {
      return { ready: false, reason: waiting.text };
    }
    const site = yield* siteOf(service);
    if (!(yield* asks.serves)) {
      return notReady("no_keeper");
    }
    const answer = yield* asks.site(site);
    if (Option.isNone(answer)) {
      return notReady("not_answered");
    }
    if (answer.value.ready) {
      const choices = yield* appChoices(service).pipe(Effect.option);
      if (Option.isNone(choices)) {
        return notReady("other");
      }
      const options = yield* homesOf(site, asks.lists, asks.listing);
      const { brings, brings_line: line } = answer.value;
      const ready: Types.Mutable<typeof webCanSignInFn.output.Type> = {
        ready: true,
        ...choices.value,
      };
      if (brings !== undefined) {
        ready.own_hosts = brings;
        if (
          line !== undefined &&
          brings.includes(line.host) &&
          PLAIN_PART.test(line.name)
        ) {
          ready.own_line = line;
        }
      }
      return options.homes.length === 0 ? ready : { ...ready, ...options };
    }
    const row = notReady(answer.value.why, answer.value);
    if (row.route_state === undefined) {
      return row;
    }
    const configuration = yield* TailscaleConfiguration.use(Effect.option);
    return Option.isSome(configuration)
      ? {
          ...row,
          tailscale: {
            configuration_id: configuration.value.id,
            page: true as const,
          },
        }
      : row;
  });

export const webCanSignInLive = implement(webCanSignInFn, (input) =>
  Effect.gen(function* webCanSignInHandler() {
    const service = yield* findService(input.service);
    (yield* EvlogLogger).set({ connect: { service: service.id } });
    return yield* webAnswer(service, askedNow);
  })
);

export const webSignInLive = implement(webSignInFn, (input) =>
  Effect.gen(function* webSignInHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findForStart(input.service);
    const site = yield* siteOf(service);
    // An app account's name is of another suite: startWebSignIn finds its website's.
    const account =
      input.account === undefined && input.app_account !== undefined
        ? input.app_account
        : yield* accountFor(suiteOf(service), input.account);
    const started = yield* startWebSignIn(
      service,
      site,
      account,
      input.account !== undefined,
      input.account !== undefined && input.again === true,
      input
    );
    log.set({
      connect: { account: started.account, service: service.id, site },
    });
    return started;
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
    const { checking, continued } = yield* call(webContinue, {
      account: input.account,
      site,
    }).pipe(
      Effect.mapError(() =>
        signInFailed("service", say("web-sign-in.not-continued", { suite }))
      )
    );
    // A keeper from before kept sign-ins never says it is still checking.
    const answer =
      checking === true
        ? { checking: true as const, continued }
        : { continued };
    log.set({ connect: answer });
    if (!continued && checking !== true) {
      // Nothing waited any more: the account stops saying that something does.
      yield* readOnHint(site);
    }
    return answer;
  })
);
