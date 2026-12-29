// A sign-in in iii's browser, from connect's Connections page: connect starts it as it starts any
// OAuth sign-in (the state and the PKCE verifier stay here), and opens the service's consent page
// in a tab of iii's browser instead of the person's own. The tab may come back to the hub only on
// connect's own path (`allow`), which the browser honours only when its operator listed that path
// for connect, and which connect asks about before anyone clicks; the callback is taken only from
// that tab, finishes the sign-in and closes it. The tab lives exactly as long as the sign-in: past
// its expiry the browser closes it and connect forgets the sign-in. A connect that restarts
// meanwhile finishes it when its tab comes back (kept-sign-ins.ts).
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Schedule,
} from "effect";
import { asUnit, call, EvlogLogger, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  accountFor,
  accountsOf,
  findService,
  movedAmong,
  onOf,
  suiteOf,
} from "./accounts.ts";
import { leaveBrowserPanel, panelBefore } from "./browser-panel.ts";
import type { PanelBefore } from "./browser-panel.ts";
import { configuredBase } from "./callback.ts";
import {
  browserCanStart,
  browserSessions,
  browserStart,
  browserStop,
} from "./callees.ts";
import { canSignInHereFn, hasConsentPage, signInHereFn } from "./contracts.ts";
import type { NotHere, Service } from "./contracts.ts";
import { BegunOnPage, consented } from "./declared-gate.ts";
import { Operator } from "./operator.ts";
import { seeingOwn } from "./own-services.ts";
import { servedBy } from "./redirects.ts";
import { say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import { settings } from "./settings.ts";
import { StartedFrom } from "./sign-in-origin.ts";
import { SignIns } from "./sign-in.ts";
import { notYet, findForStart } from "./start-service.ts";

/**
 * How long a callback waits for the browser to say which tab it opened, when the service sent
 * the tab back before the browser answered connect: well inside the browser's own wait for it.
 */
const TAB_ARRIVES_MS = 3000;

/**
 * How long the browser may take to open a sign-in's tab. The page waits 20 seconds for all of the
 * start (ui/src/state.ts): a slow browser is answered before that, while the page still hears it.
 */
const OPENS_WITHIN = "12 seconds";

/** How long connect still listens for the answer after that, to close a tab that opened late. */
const ANSWERS_WITHIN = "2 minutes";

/** The header iii's browser sets, itself, on every request it fulfils on a tab's excepted path. */
export const SESSION_HEADER = "iii-browser-session";

/** The worker the browser names as the starter of connect's tabs. */
const CONNECT = "connect";

/** The one path of the hub a sign-in's tab may reach: connect's own, where its callback is. */
export const allowedPath = (base: string) => `${base}/connect/`;

type Why = typeof NotHere.Type;

/** Why not here, in connect's words, by code. */
const SAID: Record<Why, Said> = {
  moved: say("sign-in-here.why.moved"),
  no_browser: say("sign-in-here.why.no-browser"),
  no_pkce: say("sign-in-here.why.no-pkce"),
  not_allowed: say("sign-in-here.why.not-allowed"),
  not_configured: say("sign-in-here.why.not-configured"),
  not_oauth: say("sign-in-here.why.not-oauth"),
  other: say("sign-in-here.why.other"),
  unknown: say("sign-in-here.why.unknown"),
  unsupported: say("sign-in-here.why.unsupported"),
};

/** Not here, and why in connect's words. */
const elsewhere = (why: Why) => ({
  outcome: "elsewhere" as const,
  reason: SAID[why].text,
  why,
});

/**
 * The address a sign-in in iii's browser comes back to: public_url as it is configured, never the
 * http worker's own address, and only https, or http on this machine where the operator allows it
 * for a scratch engine (CONNECT_SIGN_IN_HERE_LOOPBACK). Read once per sign-in and used for both the
 * redirect and the tab's `allow`.
 */
export const hereBase = Effect.gen(function* hereBase() {
  const { public_url: configured } = yield* settings.get;
  const { signInHereLoopback } = yield* Operator;
  return configuredBase(configured, signInHereLoopback);
});

/** Why a service itself never opens in iii's browser, if it does not. */
const serviceRefusal = (service: Service): Option.Option<Why> => {
  if (!hasConsentPage(service)) {
    return Option.some<Why>("not_oauth");
  }
  return service.auth.checks_pkce === false
    ? Option.some<Why>("no_pkce")
    : Option.none();
};

/**
 * Why no sign-in can open in iii's browser now, if none can: asked of the browser itself for
 * exactly connect's path on `base`, opening nothing. The same for every service.
 */
export const browserRefusal = Effect.fnUntraced(function* browserRefusal(
  base: Option.Option<string>
) {
  if (Option.isNone(base)) {
    return Option.some<Why>("not_configured");
  }
  if (Option.isNone(yield* servedBy(browserStart.id))) {
    return Option.some<Why>("no_browser");
  }
  // A browser that cannot answer this has no sign-in tabs connect can close.
  // An internal function of the browser's, so the engine lists it only when asked.
  if (Option.isNone(yield* servedBy(browserCanStart.id, true))) {
    return Option.some<Why>("unsupported");
  }
  const asked = yield* call(browserCanStart, {
    allow: [allowedPath(base.value)],
  }).pipe(Effect.option);
  if (Option.isNone(asked)) {
    return Option.some<Why>("unknown");
  }
  if (asked.value.exception_tabs !== 1) {
    return Option.some<Why>("unsupported");
  }
  return asked.value.granted
    ? Option.none<Why>()
    : Option.some<Why>("not_allowed");
});

/** Why a service's sign-in cannot open in iii's browser now, if it cannot. */
const whyNotHere = <E, R>(
  service: Service,
  browser: Effect.Effect<Option.Option<Why>, E, R>
) => {
  const own = serviceRefusal(service);
  return Option.isSome(own) ? Effect.succeed(own) : browser;
};

/** Whether a service's sign-in can open there, as the page is told; `browser` is browserRefusal. */
export const hereAnswer = <E, R>(
  service: Service,
  browser: Effect.Effect<Option.Option<Why>, E, R>
) =>
  Effect.gen(function* answering() {
    const waiting = notYet(service);
    if (waiting !== undefined) {
      return { ready: false, reason: waiting.text };
    }
    const why = yield* whyNotHere(service, browser);
    return Option.isNone(why)
      ? { ready: true }
      : {
          ready: false,
          reason: elsewhere(why.value).reason,
          why: why.value,
        };
  });

/**
 * Whether `tab` is open in iii's browser as a tab connect started on its excepted path, or none
 * while the browser does not say.
 */
const connectsTab = Effect.fnUntraced(function* connectsTab(tab: string) {
  // Swallowed on purpose: none is the answer, and whoever asks again says what it gave up.
  const listed = yield* call(browserSessions, {}).pipe(Effect.option);
  return listed.pipe(
    Option.map(({ sessions }) =>
      sessions.some(
        (session) =>
          session.session_id === tab &&
          session.host_exception === true &&
          session.host_exception_starter === CONNECT
      )
    )
  );
});

/** A sign-in started here: its tab once the browser said which, and whether it already ended. */
/** Which tab a callback should come from, as far as connect knows now. */
type Expected =
  | { readonly kind: "not_here" }
  | { readonly kind: "tab"; readonly tab: string }
  | { readonly kind: "waiting" }
  | { readonly kind: "gone" };

/** Whose a sign-in started here is: its suite and account, said when it ends without connecting. */
export interface SignInOf {
  readonly suite: string;
  readonly account: string;
}

/** A person may consent in the last second: its answer is still being finished after the expiry. */
const FINISHES_WITHIN_MS = 60_000;
/** The browser's answer to a start: none when it refused or failed. */
type Started = Option.Option<typeof browserStart.output.Type>;

const sameAccount = (one: SignInOf, other: SignInOf | undefined) =>
  one.suite === other?.suite && one.account === other.account;

interface Pending {
  readonly of: SignInOf;
  tab: string | undefined;
  ended: boolean;
  /** A later sign-in for the same account took its place. */
  replaced?: true;
  until: number;
  readonly arrived: Deferred.Deferred<string | undefined>;
}

const stop = (tab: string) =>
  call(browserStop, { session_id: tab }).pipe(
    Effect.tapError(() => Effect.logWarning("a sign-in's tab was not closed")),
    // Swallowed on purpose: the tab closes at the sign-in's expiry all the same.
    Effect.ignore
  );

interface Tabs {
  /**
   * Asks the browser for a sign-in's tab: its answer, or none when it did not give one in time. A
   * tab it opens after that, or after nobody waits any more, is closed as soon as it says so.
   */
  readonly start: (
    input: typeof browserStart.input.Type
  ) => Effect.Effect<Option.Option<Started>>;
  /** A sign-in whose tab is being opened now, until its expiry (epoch ms). */
  readonly opening: (
    state: string,
    until: number,
    of: SignInOf,
    /** The browser's tabs if the console shows no Browser panel yet (browser-panel.ts). */
    before?: PanelBefore
  ) => Effect.Effect<void>;
  /**
   * The tab the browser opened for a sign-in. One that already ended (its callback came first)
   * is closed at once.
   */
  readonly bind: (state: string, tab: string) => Effect.Effect<void>;
  /**
   * This sign-in takes the place of those started before it for the same suite and account: each is
   * forgotten by `forget` first, since without its tab on record a callback from anywhere could
   * finish it, and then its tab closes. The panel stays for this one. One `forget` says no longer
   * waits is being saved: it is left to its own end.
   */
  readonly replaceEarlier: (
    state: string,
    forget: (earlier: string) => Effect.Effect<boolean, never, IIIWorker>
  ) => Effect.Effect<void, never, IIIWorker>;
  /**
   * A sign-in connected this account: those still under way for it that `overtaken` ends close
   * their tabs. Before `release`, which then leaves the panel to those that go on.
   */
  readonly endOvertaken: (
    of: SignInOf,
    overtaken: (other: string) => Effect.Effect<boolean, never, IIIWorker>
  ) => Effect.Effect<void, never, IIIWorker>;
  /** The next sign-in of the same press takes over the tab of the one that finished. */
  readonly move: (
    from: string | undefined,
    to: string,
    until: number
  ) => Effect.Effect<void>;
  /** The tab of a sign-in started before connect restarted; none when the browser had not said. */
  readonly restore: (
    state: string,
    of: SignInOf,
    tab: string | undefined,
    until: number
  ) => Effect.Effect<void>;
  /** A sign-in whose tab never opened: forgotten. */
  readonly forget: (state: string) => Effect.Effect<void>;
  /**
   * For a sign-in, the tab connect opened for it, waiting briefly for the browser's answer when
   * the callback came first: `not_here` for a sign-in not started here, `waiting` while the
   * browser has not answered, `gone` once its tab will not open.
   */
  readonly tabOf: (state: string | undefined) => Effect.Effect<Expected>;
  /**
   * The sign-in with this state ended at its callback: its tab closes once the person has seen
   * connect's page, or as soon as the browser says which it is.
   */
  readonly release: (
    state: string | undefined
  ) => Effect.Effect<Option.Option<SignInOf & { readonly tab?: string }>>;
}

/** The tabs of sign-ins started here, by the sign-in's state. In memory; one kept through a restart puts its own back. */
export class SignInTabs extends Context.Service<SignInTabs, Tabs>()(
  "connect/SignInTabs"
) {}

/**
 * The sign-ins' tabs, each closed `closeAfterMs` after its sign-in ended, a callback waiting at
 * most `tabArrivesMs` for the browser to say which tab it opened (tests wait less).
 */
export const signInTabsLayer = (
  closeAfterMs: number,
  tabArrivesMs: number = TAB_ARRIVES_MS
): Layer.Layer<SignInTabs, never, IIIWorker> =>
  Layer.effect(
    SignInTabs,
    Effect.gen(function* signInTabs() {
      const scope = yield* Effect.scope;
      const env = yield* Effect.context<IIIWorker>();
      // What closes a tab outlives the call it follows: a wide event of its own keeps its words.
      const background = <A, E>(self: Effect.Effect<A, E, IIIWorker>) =>
        self.pipe(
          asUnit(`${signInHereFn.id}#close-tab`, {}),
          Effect.provideContext(env)
        );
      const pending = new Map<string, Pending>();
      // The Browser panel is shared by the sign-ins under way: what was open before the first of
      // them, and whether one finished and left it to the others. One nobody finishes leaves the
      // panel alone: the person may be doing something else there by then.
      let before: PanelBefore;
      let finished = false;
      let closing = 0;
      // A tab has the time of every page of its press: one whose sign-in ran out on an earlier page
      // is of no use any more, and nothing else would close it when the person tries again.
      const tidy = Effect.gen(function* tidy() {
        const at = yield* Clock.currentTimeMillis;
        for (const [state, { tab, until }] of pending) {
          if (until + FINISHES_WITHIN_MS <= at) {
            pending.delete(state);
            if (tab !== undefined) {
              yield* background(stop(tab)).pipe(Effect.forkIn(scope));
            }
          }
        }
      });
      const leavePanel = Effect.gen(function* leave() {
        if (!finished) {
          return;
        }
        yield* tidy;
        // The browser's list says which sign-ins still have a tab there. One whose tab is not known
        // yet is about to: it keeps the panel.
        const opens = [...pending.values()].some(
          ({ tab }) => tab === undefined
        );
        yield* leaveBrowserPanel(opens ? undefined : before);
      });
      // Counted while it runs: a panel still closing is not one the person had open.
      const leaving = (
        first: Effect.Effect<void, never, IIIWorker>,
        then: Effect.Effect<void, never, IIIWorker> = leavePanel
      ) => {
        closing += 1;
        return first.pipe(
          Effect.andThen(then),
          Effect.ensuring(
            Effect.sync(() => {
              closing -= 1;
            })
          ),
          background,
          Effect.forkIn(scope),
          Effect.asVoid
        );
      };
      const close = (tab: string, afterMs: number) =>
        leaving(Effect.sleep(afterMs).pipe(Effect.andThen(stop(tab))));
      // The panel is left to the sign-ins still under way, the one that took its place among them.
      // The tab is one remembered: it closes only while the browser says it is connect's.
      const closeReplaced = (tab: string) =>
        leaving(
          connectsTab(tab).pipe(
            // A browser that does not say is asked again a moment later.
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              times: 2,
              until: Option.isSome,
            }),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.logWarning(
                    "a replaced sign-in's tab was left open: iii's browser did not list its tabs"
                  ),
                onSome: (own) => (own ? stop(tab) : Effect.void),
              })
            )
          ),
          Effect.suspend(() => (pending.size === 0 ? leavePanel : Effect.void))
        );
      const endReplaced = Effect.fnUntraced(function* endReplaced(
        state: string,
        held: Pending
      ) {
        if (held.tab === undefined) {
          // The browser has not said which tab yet: bind closes it when it does.
          held.replaced = true;
          return;
        }
        pending.delete(state);
        yield* closeReplaced(held.tab);
      });
      return SignInTabs.of({
        start: (input) =>
          Effect.gen(function* start() {
            const asked = yield* call(browserStart, input, {
              timeout: ANSWERS_WITHIN,
            }).pipe(
              Effect.option,
              Effect.provideContext(env),
              Effect.forkIn(scope)
            );
            const closeLate = Fiber.join(asked).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.void,
                  onSome: ({ session_id: tab }) => stop(tab),
                })
              ),
              background,
              Effect.forkIn(scope)
            );
            const answer = yield* Fiber.join(asked).pipe(
              Effect.timeoutOption(OPENS_WITHIN),
              Effect.onInterrupt(() => closeLate)
            );
            if (Option.isNone(answer)) {
              yield* closeLate;
            }
            return answer;
          }),
        bind: (state, tab) =>
          Effect.gen(function* bind() {
            const held = pending.get(state);
            if (held === undefined) {
              return;
            }
            if (held.replaced === true) {
              pending.delete(state);
              yield* Deferred.succeed(held.arrived, undefined);
              yield* closeReplaced(tab);
              return;
            }
            if (held.ended) {
              pending.delete(state);
              finished = true;
              yield* Deferred.succeed(held.arrived, tab);
              yield* close(tab, 0);
              return;
            }
            // Set before a waiting callback wakes, so its release finds the tab.
            held.tab = tab;
            yield* Deferred.succeed(held.arrived, tab);
          }),
        replaceEarlier: (state, forget) =>
          Effect.gen(function* replaceEarlier() {
            const of = pending.get(state)?.of;
            for (const [other, held] of pending) {
              if (other === state) {
                return;
              }
              if (sameAccount(held.of, of) && (yield* forget(other))) {
                yield* endReplaced(other, held);
              }
            }
          }),
        endOvertaken: (of, overtaken) =>
          Effect.gen(function* endOvertaken() {
            for (const [other, held] of pending) {
              if (sameAccount(held.of, of) && (yield* overtaken(other))) {
                yield* endReplaced(other, held);
              }
            }
          }),
        move: (from, to, until) =>
          Effect.sync(() => {
            const held = from === undefined ? undefined : pending.get(from);
            if (from !== undefined && held !== undefined) {
              pending.delete(from);
              held.until = until;
              pending.set(to, held);
            }
          }),
        restore: (state, of, tab, until) =>
          Effect.gen(function* restore() {
            const arrived = yield* Deferred.make<string | undefined>();
            yield* Deferred.succeed(arrived, tab);
            pending.set(state, { arrived, ended: false, of, tab, until });
          }),
        forget: (state) =>
          Effect.gen(function* forget() {
            const held = pending.get(state);
            pending.delete(state);
            if (held !== undefined) {
              yield* Deferred.succeed(held.arrived, undefined);
              yield* leaving(Effect.void);
            }
          }),
        opening: (state, until, of, panel) =>
          Effect.gen(function* opening() {
            yield* tidy;
            if (pending.size === 0 && closing === 0) {
              before = panel;
              finished = false;
            }
            pending.set(state, {
              arrived: yield* Deferred.make<string | undefined>(),
              ended: false,
              of,
              tab: undefined,
              until,
            });
          }),
        release: (state) =>
          Effect.gen(function* release() {
            const held = state === undefined ? undefined : pending.get(state);
            if (state === undefined || held === undefined) {
              return Option.none<SignInOf & { readonly tab?: string }>();
            }
            const { tab } = held;
            if (tab === undefined) {
              // The browser has not said which tab yet: bind closes it when it does.
              held.ended = true;
              return Option.some(held.of);
            }
            pending.delete(state);
            finished = true;
            yield* close(tab, closeAfterMs);
            return Option.some({ ...held.of, tab });
          }),
        tabOf: (state) =>
          Effect.gen(function* tabOf() {
            const held = state === undefined ? undefined : pending.get(state);
            if (held === undefined) {
              return { kind: "not_here" } satisfies Expected;
            }
            if (held.tab !== undefined) {
              return { kind: "tab", tab: held.tab } satisfies Expected;
            }
            const arrived = yield* Deferred.await(held.arrived).pipe(
              Effect.timeoutOption(tabArrivesMs)
            );
            if (Option.isNone(arrived)) {
              return { kind: "waiting" } satisfies Expected;
            }
            return arrived.value === undefined
              ? ({ kind: "gone" } satisfies Expected)
              : ({ kind: "tab", tab: arrived.value } satisfies Expected);
          }),
      });
    })
  );

/** The tab closes at once: the row on Connections says how the sign-in ended. */
export const signInTabsLive = signInTabsLayer(0);

/**
 * Whether a callback came from the tab connect opened for its sign-in: the browser's own header
 * names that tab, and the browser lists it open, on its excepted path, started by connect. A
 * sign-in not started here is not asked. `not_yet` while the browser has not said which tab it
 * opened: the callback's page then asks again by itself, and the sign-in is not used up. Only the browser sets the header on a tab's excepted
 * requests (it drops one a page sends), but anything else that reaches the hub could send one, so
 * the browser's list decides.
 */
export const fromItsTab = Effect.fnUntraced(function* fromItsTab(
  state: string | undefined,
  headers: Readonly<Record<string, string>>
) {
  const expected = yield* (yield* SignInTabs).tabOf(state);
  switch (expected.kind) {
    case "not_here": {
      return "yes" as const;
    }
    case "waiting": {
      return "not_yet" as const;
    }
    case "gone": {
      return "no" as const;
    }
    case "tab": {
      if (headers[SESSION_HEADER] !== expected.tab) {
        return "no" as const;
      }
      const listed = yield* connectsTab(expected.tab);
      // A browser that does not answer now is asked again: the sign-in is not used up.
      if (Option.isNone(listed)) {
        return "not_yet" as const;
      }
      return listed.value ? ("yes" as const) : ("no" as const);
    }
    default: {
      return expected satisfies never;
    }
  }
});

/** Whether a sign-in was started in iii's browser and has not ended. */
export const isHere = (state: string | undefined) =>
  Effect.gen(function* startedHere() {
    return (yield* (yield* SignInTabs).tabOf(state)).kind !== "not_here";
  });

export const canSignInHereLive = implement(canSignInHereFn, (input) =>
  Effect.gen(function* canSignInHereHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const answer = yield* hereAnswer(
      service,
      hereBase.pipe(Effect.flatMap((base) => browserRefusal(base)))
    );
    log.set({ connect: { service: service.id } });
    if ("why" in answer) {
      log.set({ connect: { here: answer.why } });
    }
    return answer;
  }).pipe(seeingOwn)
);

export const signInHereLive = implement(signInHereFn, (input) =>
  Effect.gen(function* signInHereHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findForStart(input.service);
    const suite = suiteOf(service);
    const account = yield* accountFor(suite, input.account);
    log.set({ connect: { account, service: service.id } });
    // One address for the whole sign-in: where the service sends the tab back, and the one path
    // the tab may reach.
    const base = yield* hereBase;
    const why = yield* whyNotHere(service, browserRefusal(base));
    if (Option.isSome(why) || Option.isNone(base)) {
      const code = Option.getOrElse(why, (): Why => "not_configured");
      log.set({ connect: { here: code } });
      return elsewhere(code);
    }
    // A service that moved since the account was connected is confirmed on connect's own page,
    // which shows every new address before the sign-in goes there.
    const existing = (yield* accountsOf(suite)).find(
      (record) => record.account === account
    );
    if (
      existing !== undefined &&
      (yield* movedAmong(
        [service.id, ...Object.keys(onOf(existing)), ...(input.services ?? [])],
        existing
      )).length > 0
    ) {
      log.set({ connect: { here: "moved" } });
      return elsewhere("moved");
    }
    const signIns = yield* SignIns;
    const tabs = yield* SignInTabs;
    // Begun on the page: only connect's page may call this function.
    const started = yield* signIns
      .start(
        service,
        account,
        input.services,
        input.site?.toLowerCase(),
        input.account !== undefined,
        base.value,
        input.again === true,
        // The person's yes on the row, a consent for this account's copy, used now.
        yield* consented(service, account, input.replace),
        input.client_ref,
        input.confirm,
        input.left_out
      )
      .pipe(
        Effect.provideService(BegunOnPage, true),
        Effect.provideService(StartedFrom, { here: { account, suite } })
      );
    // Known before the browser answers, so a callback that comes first still finds its tab.
    yield* tabs.opening(
      started.state,
      started.expiresAt,
      { account, suite },
      yield* panelBefore
    );
    const at = yield* Clock.currentTimeMillis;
    // The one tab goes through every page of the press, each with its own time.
    const wholePress = Math.max(
      1,
      Math.ceil(started.expiresAt - at) * started.pages
    );
    const answered = yield* tabs
      .start({
        allow: [allowedPath(base.value)],
        incognito: input.private === true,
        preview: true,
        ttl_ms: wholePress,
        url: started.url,
      })
      .pipe(
        // Asked no more (the page went away, the call timed out): nothing will open, so a callback
        // waiting for its tab is answered now, and the sign-in is forgotten.
        Effect.onInterrupt(() =>
          signIns
            .forget(started.state)
            .pipe(Effect.andThen(tabs.forget(started.state)))
        )
      );
    const opened = Option.flatten(answered);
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
      // The sign-in first: without its tab on record, a callback from anywhere could finish it.
      yield* signIns.forget(started.state);
      yield* tabs.forget(started.state);
      // One that was only slow did not refuse anything.
      const not = Option.isNone(answered) ? "unknown" : "not_allowed";
      log.set({ connect: { here: not } });
      return elsewhere(not);
    }
    const tab = opened.value.session_id;
    // One left unfinished for the same account, such as at a page where the provider refused it,
    // would keep the panel open. A row still waiting for it, in another console, hears of it.
    yield* tabs.replaceEarlier(started.state, (earlier) =>
      signIns.forget(
        earlier,
        say("sign-in.replaced", { suite: suiteNameOf(service) })
      )
    );
    yield* tabs.bind(started.state, tab);
    yield* signIns.inTab(started.state, tab);
    log.set({ connect: { here: "opened", private: input.private === true } });
    return {
      account,
      attempt: started.attempt,
      expires_at: new Date(at + wholePress).toISOString(),
      outcome: "opened" as const,
      tab,
    };
  }).pipe(seeingOwn)
);
