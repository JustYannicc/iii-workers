// A sign-in in iii's browser, from connect's Connections page: connect starts it as it starts any
// OAuth sign-in (the state and the PKCE verifier stay here), and opens the service's consent page
// in a tab of iii's browser instead of the person's own. The tab may come back to the hub only on
// connect's own path (`allow`), which the browser honours only when its operator listed that path
// for connect; the callback finishes the sign-in and closes the tab. The tab lives exactly as long
// as the sign-in: past its expiry the browser closes it and connect forgets the sign-in.
import { Clock, Context, Effect, Layer, Option } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  findService,
  movedAmong,
  onOf,
  publicUrl,
  suiteOf,
  accountFor,
  accountsOf,
} from "./accounts.ts";
import { browserStart, browserStop } from "./callees.ts";
import { canSignInHereFn, isOAuth, signInHereFn } from "./contracts.ts";
import type { NotHere, Service } from "./contracts.ts";
import { servedBy } from "./redirects.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";
import { SignIns } from "./sign-in.ts";

/** How long the tab shows connect's page once the sign-in finished, before it closes. */
const DONE_PAGE_MS = 3000;

/** The one path of the hub a sign-in's tab may reach: connect's own, where its callback is. */
export const allowedPath = (base: string) => `${base}/connect/`;

type Why = typeof NotHere.Type;

/** Why not here, in connect's words, by code. */
const SAID: Record<Why, Said> = {
  moved: say("sign-in-here.why.moved"),
  no_browser: say("sign-in-here.why.no-browser"),
  no_pkce: say("sign-in-here.why.no-pkce"),
  not_allowed: say("sign-in-here.why.not-allowed"),
  not_oauth: say("sign-in-here.why.not-oauth"),
  other: say("sign-in-here.why.other"),
};

/** Not here, and why in connect's words. */
const elsewhere = (why: Why) => ({
  reason: SAID[why].text,
  state: "elsewhere" as const,
  why,
});

/** Why a service's sign-in cannot open in iii's browser now, if it cannot. */
const whyNotHere = Effect.fnUntraced(function* whyNotHere(service: Service) {
  if (!isOAuth(service)) {
    return Option.some<Why>("not_oauth");
  }
  if (service.auth.checks_pkce === false) {
    return Option.some<Why>("no_pkce");
  }
  if (Option.isNone(yield* servedBy(browserStart.id))) {
    return Option.some<Why>("no_browser");
  }
  return Option.none<Why>();
});

interface Tabs {
  /** The tab a started sign-in's consent page opened in, kept until the sign-in ends. */
  readonly bind: (
    state: string,
    tab: string,
    until: number
  ) => Effect.Effect<void>;
  /**
   * The sign-in with this state ended (finished or refused at the callback): its tab closes once
   * the person has seen connect's page. Nothing for a state no tab was opened for.
   */
  readonly release: (state: string | undefined) => Effect.Effect<void>;
}

/** The tabs of sign-ins started here, by the sign-in's state. In memory, as the sign-ins are. */
export class SignInTabs extends Context.Service<SignInTabs, Tabs>()(
  "connect/SignInTabs"
) {}

/** The sign-ins' tabs, each closed `closeAfterMs` after its sign-in ended (tests close at once). */
export const signInTabsLayer = (
  closeAfterMs: number
): Layer.Layer<SignInTabs, never, IIIWorker> =>
  Layer.effect(
    SignInTabs,
    Effect.gen(function* signInTabs() {
      const scope = yield* Effect.scope;
      const env = yield* Effect.context<IIIWorker>();
      const tabs = new Map<
        string,
        { readonly tab: string; readonly until: number }
      >();
      const tidy = (at: number) => {
        // The browser closed these itself (their ttl is the sign-in's expiry).
        for (const [state, held] of tabs) {
          if (held.until <= at) {
            tabs.delete(state);
          }
        }
      };
      const close = (tab: string) =>
        Effect.sleep(closeAfterMs).pipe(
          Effect.andThen(call(browserStop, { session_id: tab })),
          Effect.tapError(() =>
            Effect.logWarning("a sign-in's tab was not closed")
          ),
          // Swallowed on purpose: the tab closes at the sign-in's expiry all the same.
          Effect.ignore,
          Effect.provideContext(env)
        );
      return SignInTabs.of({
        bind: (state, tab, until) =>
          Effect.gen(function* bind() {
            tidy(yield* Clock.currentTimeMillis);
            tabs.set(state, { tab, until });
          }),
        release: (state) =>
          Effect.gen(function* release() {
            const held = state === undefined ? undefined : tabs.get(state);
            if (state === undefined || held === undefined) {
              return;
            }
            tabs.delete(state);
            yield* close(held.tab).pipe(Effect.forkIn(scope), Effect.asVoid);
          }),
      });
    })
  );

export const signInTabsLive = signInTabsLayer(DONE_PAGE_MS);

export const canSignInHereLive = implement(canSignInHereFn, (input) =>
  Effect.gen(function* canSignInHereHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    log.set({ connect: { service: service.id } });
    const why = yield* whyNotHere(service);
    if (Option.isNone(why)) {
      return { ready: true };
    }
    log.set({ connect: { here: why.value } });
    const { reason } = elsewhere(why.value);
    return { ready: false, reason, why: why.value };
  })
);

export const signInHereLive = implement(signInHereFn, (input) =>
  Effect.gen(function* signInHereHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const suite = suiteOf(service);
    const account = yield* accountFor(suite, input.account);
    log.set({ connect: { account, service: service.id } });
    const why = yield* whyNotHere(service);
    if (Option.isSome(why)) {
      log.set({ connect: { here: why.value } });
      return elsewhere(why.value);
    }
    // A service that moved since the account was connected is confirmed on connect's own page,
    // which shows every new address before the sign-in goes there.
    const existing = (yield* accountsOf(suite)).find(
      (record) => record.account === account
    );
    if (
      existing !== undefined &&
      (yield* movedAmong(
        [service.id, ...Object.keys(onOf(existing))],
        existing
      )).length > 0
    ) {
      log.set({ connect: { here: "moved" } });
      return elsewhere("moved");
    }
    const signIns = yield* SignIns;
    const started = yield* signIns.start(
      service,
      account,
      [],
      input.site?.toLowerCase(),
      input.account !== undefined
    );
    const at = yield* Clock.currentTimeMillis;
    const opened = yield* call(browserStart, {
      allow: [allowedPath(yield* publicUrl)],
      incognito: input.private === true,
      preview: true,
      ttl_ms: Math.max(1, Math.ceil(started.expiresAt - at)),
      url: started.url,
    }).pipe(Effect.option);
    // The browser's own words (its error) are never read: only whether a tab opened.
    const failed = Option.isSome(opened)
      ? Option.fromNullishOr(opened.value.error)
      : Option.none();
    if (Option.isNone(opened) || Option.isSome(failed)) {
      if (Option.isSome(opened)) {
        yield* call(browserStop, { session_id: opened.value.session_id }).pipe(
          Effect.ignore
        );
      }
      yield* signIns.forget(started.state);
      log.set({ connect: { here: "not_allowed" } });
      return elsewhere("not_allowed");
    }
    const tab = opened.value.session_id;
    yield* (yield* SignInTabs).bind(started.state, tab, started.expiresAt);
    log.set({ connect: { here: "opened", private: input.private === true } });
    return {
      account,
      expires_at: new Date(started.expiresAt).toISOString(),
      state: "opened" as const,
      tab,
    };
  })
);
