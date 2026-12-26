// Testing a service worker that drives its website through web-sessions (`web-sessions/testing`):
// web-sessions' real functions on a test worker, with its real steps, previews, owners and
// failures, driving a browser without layout or JavaScript through pages the test scripts. Each
// origin of the description is served on 127.0.0.1 and registered with that address, so nothing
// leaves the machine; a scripted page links by path. Accounts are signed in as connect would
// leave them, and no pace is kept.
//
//   import { withWebSessions } from "web-sessions/testing";
//   const shop = defineSite({ id: "shop", origins: ["https://shop.example.com"], ... });
//   const h = await withWebSessions(shop, { "/cart": "<p class=total>4.80</p>" });
//   const result = await h.run(shop.run({ intent: "read", steps: [...] }));
//   assert.deepEqual(h.seen.map((r) => r.path), ["/cart"]);
import { Clock, Effect, Layer, ManagedRuntime, Result } from "effect";
import type { Types } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  changedLive,
  checkLive,
  forgetLive,
  listAccountsLive,
  signInLive,
} from "./account-functions.ts";
import { LoopbackAllowed } from "./addresses.ts";
import { downloadLive, jsonLive } from "./calls.ts";
import { registrationContract, register } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { discoverLive, discoveriesLive } from "./discovery.ts";
import { endSignInLive } from "./end-sign-in.ts";
import { registerLive, runLive } from "./functions.ts";
import { OriginAlias } from "./origin.ts";
import { Operator } from "./owners.ts";
import { Pace } from "./pace.ts";
import { saveAccount } from "./records.ts";
import { noteAccount } from "./registry.ts";
import { listRoutesLive } from "./routes-list.ts";
import { hostsOf } from "./rules.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { canSignInLive, continueSignInLive } from "./sign-in-ready.ts";
import { signInResultsLayer } from "./sign-in-results.ts";
import { siteHostsLive } from "./site-hosts.ts";
import type { Api, Auth } from "./site-shape.ts";
import { memorySessions } from "./store.ts";
import { fakeBrowser } from "./testing/fake-browser.ts";
import type { LivePage } from "./testing/fake-browser.ts";
import { serveSite, SESSION_COOKIE } from "./testing/scripted-site.ts";
import type { Pages, SiteRequest } from "./testing/scripted-site.ts";
import { fakeSecrets } from "./testing/secrets.ts";
import { forgetTokens } from "./tokens.ts";
import { discardLive } from "./unconfirmed-functions.ts";

export { signInResultsLayer } from "./sign-in-results.ts";
export type { Answer, Pages, SiteRequest } from "./testing/scripted-site.ts";
export type { LivePage } from "./testing/fake-browser.ts";

export interface Options {
  /** The code a call of this function fails with in the engine instead of running, if it does. */
  readonly failsWith?: ((functionId: string) => string | undefined) | undefined;
  /**
   * What the open page does on its own after each read, as its script would (a price that
   * moves): called with how many reads the tab has made.
   */
  readonly pageChanges?: (reads: number, page: LivePage) => void;
  /** Runs before each look at the open page; an address it gives is where the page moved to. */
  readonly beforeProbe?: (
    url: URL,
    mode?: "document" | "indicator"
  ) => Promise<string | undefined>;
  /** The accounts signed in from the start; `["personal"]` unless given. */
  readonly accounts?: readonly string[];
  /** The service worker's name, which its calls come from; the site's id unless given. */
  readonly worker?: string;
  /**
   * The service worker's own functions (`serve(...)`), served beside web-sessions', without the
   * kit's `registered`: the site is registered here, at the addresses that serve it.
   */
  readonly functions?: Layer.Layer<never, never, IIIWorker>;
  /** web-sessions' settings, over its defaults. */
  readonly settings?: Partial<Settings>;
  /**
   * What the person does in a sign-in tab (`web-sessions::accounts::sign-in` without a login):
   * whether they press Continue. They never do unless this says so.
   */
  readonly person?: () => Promise<boolean>;
  /**
   * Sites pinned to a worker of another name, by site id, as `WEB_SESSIONS_SITE_OWNERS` pins them
   * on an engine: for a service worker serving several sites, or named otherwise than its site.
   */
  readonly owners?: Readonly<Record<string, string>>;
}

const defaults: Settings = {
  keep_alive_hours: 12,
  max_steps: 60,
  missed_check_hours: 1,
  missed_check_most_hours: 6,
  most_download_megabytes: 10,
  most_wait_ms: 30_000,
  pace_ms: 1000,
  routes: {},
  sign_in_minutes: 1,
  signed_out_tries: 4,
  signed_out_tries_hours: 24,
};

/** The description with each origin it names replaced by `at` of it. */
const served = (site: Site, at: (origin: string) => string): Site => {
  const auth = (a: Auth): Auth => {
    if ("origin" in a) {
      return { ...a, origin: at(a.origin) };
    }
    if (!("token" in a)) {
      return a;
    }
    const token: Types.Mutable<typeof a.token> = { ...a.token };
    if (token.origin !== undefined) {
      token.origin = at(token.origin);
    }
    if (token.code_from !== undefined) {
      const { provider } = token.code_from;
      token.code_from = { ...token.code_from, provider: at(provider) };
    }
    return { ...a, token };
  };
  const api = (one: Api): Api => {
    const moved: Types.Mutable<Api> = { ...one, origin: at(one.origin) };
    if (one.auth !== undefined) {
      moved.auth = one.auth.map(auth);
    }
    return moved;
  };
  const moved: Types.Mutable<Site> = {
    ...site,
    endpoints: site.endpoints.map((e) => {
      const endpoint: Types.Mutable<Site["endpoints"][number]> = { ...e };
      if (e.origin !== undefined) {
        endpoint.origin = at(e.origin);
      }
      return endpoint;
    }),
    origins: site.origins.map(at),
  };
  if (site.apis !== undefined) {
    moved.apis = site.apis.map(api);
  }
  if (site.sign_in_at !== undefined) {
    moved.sign_in_at = Object.fromEntries(
      Object.entries(site.sign_in_at).map(([home, provider]) => [
        at(home),
        at(provider),
      ])
    );
  }
  return moved;
};

/**
 * web-sessions serving `kit`'s site (what `defineSite` returned), its pages answered from
 * `pages`. Fails when web-sessions refuses the description, as it would on the engine.
 */
export const withWebSessions = async (
  kit: { readonly site: Site },
  pages: Pages,
  options: Options = {}
) => {
  const { site } = kit;
  const worker = options.worker ?? site.id;
  const seen: SiteRequest[] = [];
  const events: WideEvent[] = [];
  const tabRequests: URL[] = [];
  const signedOut = new Set<string>();
  // Every host the description names is one of these: registration refuses any other.
  const scripted = await serveSite(hostsOf(site), pages, seen, (session) =>
    session === undefined || signedOut.has(session) ? undefined : session
  );
  const onThisMachine = served(
    site,
    (origin) => scripted.addressOf.get(origin) ?? origin
  );
  const { beforeProbe } = options;
  const browser = fakeBrowser({
    beforeProbe: async (url, _tab, mode) => await beforeProbe?.(url, mode),
    onRead: options.pageChanges,
    servedAt: (origin) => scripted.addressOf.get(origin) ?? origin,
    send: async (url, init) => {
      const origin = scripted.originAt.get(url.origin);
      if (origin === undefined) {
        throw new Error(
          `${url.href} is not on the site's scripted origins; a scripted page links by path`
        );
      }
      tabRequests.push(new URL(`${origin}${url.pathname}${url.search}`));
      return await fetch(url, init);
    },
  });
  if (options.person !== undefined) {
    const { person } = options;
    browser.person = async () => await person();
  }
  const sessions = memorySessions();
  // A call names the description's origins; web-sessions knows them by the addresses serving them.
  const alias = (origin: string) => scripted.addressOf.get(origin) ?? origin;
  const state = memoryState();
  const vault = new Map<string, string>();
  const functions = serve(
    runLive,
    jsonLive,
    downloadLive,
    registerLive,
    siteHostsLive,
    listRoutesLive,
    listAccountsLive,
    signInLive,
    canSignInLive,
    continueSignInLive,
    endSignInLive,
    checkLive,
    forgetLive,
    discardLive,
    changedLive,
    discoverLive,
    discoveriesLive
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        browser.layer,
        signInResultsLayer,
        sessions,
        Layer.succeed(Pace, Pace.of({ turn: () => Effect.void })),
        // Owned by its id unless pinned, as on an engine; managed by connect.
        Layer.succeed(Operator)({
          handOver: {},
          managers: ["connect"],
          owners: options.owners ?? {},
        }),
        // The site is served on this machine.
        Layer.succeed(LoopbackAllowed)(true),
        Layer.succeed(OriginAlias)(alias),
        settings.of({ ...defaults, ...options.settings })
      )
    )
  );
  /** The engine as each worker named so far: web-sessions' functions and the service's. */
  const engines = new Map<
    string,
    ManagedRuntime.ManagedRuntime<IIIWorker, never>
  >();
  const engineAs = (name: string, caller: string) => {
    const key = `${name} ${caller}`;
    const kept = engines.get(key);
    if (kept !== undefined) {
      return kept;
    }
    const made = ManagedRuntime.make(
      Layer.mergeAll(functions, options.functions ?? Layer.empty).pipe(
        Layer.provideMerge(
          testLayer({
            caller: { worker: caller },
            intercept: (request, proceed) => {
              const { functionId } = request;
              const code = options.failsWith?.(functionId);
              return code === undefined
                ? fakeSecrets(vault)(request, proceed)
                : Effect.fail(
                    new CallFailed({ code, functionId, message: code })
                  );
            },
            name,
            onEvent: (event) => {
              events.push(event);
            },
            state,
          })
        )
      )
    );
    engines.set(key, made);
    return made;
  };
  /**
   * Runs `effect` as the service worker (`worker`, or another one). A call it makes comes from
   * `caller`, the worker by default: `{ caller: "harness" }` is an agent's call through the
   * harness, while what the called function calls in turn still comes from the worker.
   */
  const run = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker>,
    as: { readonly worker?: string; readonly caller?: string } = {}
  ) => {
    const name = as.worker ?? worker;
    return await engineAs(name, as.caller ?? name).runPromise(
      Effect.result(effect)
    );
  };
  const close = async () => {
    await Promise.all(
      [...engines.values()].map(async (e) => {
        await e.dispose();
      })
    );
    engines.clear();
    await scripted.close();
  };

  /**
   * Signs `account` in, as connect leaves an account a person signed in. For a site whose origins
   * sign in on their own (`sign_in_at`), `origins` are those it is signed in on; its first unless
   * given.
   */
  const connect = async (
    account: string,
    signed: { readonly origins?: readonly string[] } = {}
  ) => {
    signedOut.delete(account);
    const key = `${site.id}/${account}`;
    const done = await run(
      Effect.gen(function* signedIn() {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString();
        const on =
          signed.origins === undefined
            ? {}
            : { signed_in_on: signed.origins.map(alias) };
        const kept = sessions.kept.get(key);
        yield* Effect.sync(() => {
          sessions.kept.set(
            key,
            kept === undefined
              ? {
                  cookies: [
                    {
                      domain: "127.0.0.1",
                      name: SESSION_COOKIE,
                      path: "/",
                      value: account,
                    },
                  ],
                  hosts: [...hostsOf(onThisMachine)],
                  saved_at: at,
                  storage: {},
                  ...on,
                }
              : { ...kept, ...on }
          );
        });
        yield* saveAccount({
          account,
          checked_at: at,
          site: site.id,
          state: "connected",
        });
        yield* noteAccount(site.id, account, true);
        // A token another test's site handed out is no token of this one.
        forgetTokens(site.id, account);
      })
    );
    if (Result.isFailure(done)) {
      throw new Error(`could not sign ${account} in: ${done.failure.message}`);
    }
  };

  try {
    const registered = await run(
      call(register, {
        ...onThisMachine,
        contract: registrationContract(onThisMachine),
      })
    );
    if (Result.isFailure(registered)) {
      throw new Error(
        `web-sessions refused ${site.id}'s description: ${registered.failure.message}`
      );
    }
    for (const account of options.accounts ?? ["personal"]) {
      // oxlint-disable-next-line no-await-in-loop -- accounts are signed in one after another, as a person would
      await connect(account);
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    /**
     * Runs an effect, such as one of the kit's calls or a call of the service's own function, as
     * the service worker (or as `{ worker }`) and gives its result; `{ caller: "harness" }` makes
     * the effect's own calls come as an agent's through the harness.
     */
    run,
    /** Every request the site received, in order: page loads, submitted forms, JSON calls. */
    seen,
    /** Requests sent by the browser, with the site's original origins. */
    tabRequests,
    /** The wide events emitted by the test worker. */
    events,
    /** The session saved for an account: what the next call as it starts from. */
    savedOf: (account: string) => sessions.kept.get(`${site.id}/${account}`),
    /** Everything typed into a field, in order. */
    typed: browser.typedValues,
    /** How many tabs were opened, and how many are open now. */
    tabs: browser.opened,
    /** Signs an account in, or in again after `signOut`. */
    connect,
    /**
     * The site ends the account's session: its pages see no account from now on
     * (`request.account` is undefined), and web-sessions finds out when a page tells it so.
     */
    signOut: (account: string) => {
      signedOut.add(account);
    },
    /** Stops serving the site and shuts the test engine down. */
    close,
  };
};
