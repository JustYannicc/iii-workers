// The worker's functions on a test worker, talking over HTTP to a fresh stand-in shop, with the
// wide events they leave. `today` pins the stand-in's calendar so slots are the same every run.
// A spend goes to the shop through web-sessions, as the request the person approved: here
// `web-sessions::json` stands in, answered by the same shop (tests/approved.test.ts runs it on
// web-sessions' own functions).
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, memoryState } from "iii-effect";
import type {
  FunctionSpec,
  IIIWorker,
  MemoryState,
  TestLayerOptions,
} from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { json } from "web-sessions/contracts";
import type { CallFailure } from "web-sessions/contracts";
import type { Pages } from "web-sessions/testing";

import manifest from "../package.json" with { type: "json" };
import {
  onCartUnavailable,
  onOrderChanged,
  placeOrder,
  watchJob,
} from "../src/contracts.ts";
import type { Quote } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { webSessions } from "../src/migros/web-sessions.ts";
import type { Route } from "../src/route.ts";
import { ACCOUNT_SITE, SITE, standIn } from "../src/route.ts";
import { settings } from "../src/settings.ts";
import { forgetting, slotWatching } from "../src/slot-watch.ts";
import { remove } from "../src/store.ts";
import { lookerLive } from "../src/watch.ts";
import { serveShop } from "../stand-in/serve.ts";
import { makeShop } from "../stand-in/shop.ts";
import type { Shop } from "../stand-in/shop.ts";
import { onceConfirmed } from "./unconfirmed.ts";

export const TODAY = "2099-06-01";
export const SLOT = "2099060214";

export const defaults = {
  paceMillis: 2000,
  quoteMinutes: 10,
  searchLimit: 20,
  watch: true,
  watchAccounts: [] as string[],
  watchMinutes: 15,
};

/** The stand-in shop's one account. */
export const ACCOUNT = "default";

type Asked = typeof json.input.Type;

export interface World {
  readonly shop: Shop;
  readonly events: WideEvent[];
  readonly state: MemoryState;
  /** Every call made to `web-sessions::json`, in order. */
  readonly asked: Asked[];
}

/** web-sessions, standing in: each call answered by `shop`, as the account or a visitor. */
export const throughShop = (shop: Shop, asked: Asked[]) => (input: Asked) =>
  Effect.sync(() => {
    asked.push(input);
    const answer = shop.handle({
      // The stand-in shop knows one account; every named one stands for it.
      account: input.guest === true ? undefined : ACCOUNT,
      body: input.body,
      host: input.origin === ACCOUNT_SITE ? "account" : "www",
      method: input.method,
      path: input.path,
      query: new URLSearchParams(input.query ?? {}),
    });
    return {
      account: input.account ?? ACCOUNT,
      body: Schema.decodeUnknownSync(Schema.Json)(answer.body ?? null),
      status: answer.status,
    };
  });

export const withShop = async <A, E>(
  effect: (world: World) => Effect.Effect<A, E, IIIWorker | Route>,
  options: {
    readonly shop?: Shop;
    readonly at?: number;
    readonly observed?: TestLayerOptions["observed"];
    readonly observers?: TestLayerOptions["observers"];
    readonly settings?: Partial<typeof defaults>;
    /** Runs around every call the worker sends, as `testLayer`'s `intercept`. */
    readonly intercept?: TestLayerOptions["intercept"];
    /**
     * The route: the stand-in shop over HTTP (default), or the real route through web-sessions,
     * with `web-sessions::json` answered by this function.
     */
    readonly webSessions?: (
      input: typeof json.input.Type
    ) => Effect.Effect<typeof json.output.Type, typeof CallFailure.Type>;
    /** What the real route does with a read at a guessed address; sent unless given. */
    readonly guesses?: "refused" | "sent";
    /**
     * Which worker: as it will be once every route is confirmed (default, tests/unconfirmed.ts),
     * or as the worker serves it now (`"served"`), its writes refusing.
     */
    readonly worker?: "served";
  } = {}
) => {
  const shop = options.shop ?? makeShop({ today: TODAY });
  const server = await serveShop(shop);
  gate.clear();
  const world: World = { asked: [], events: [], shop, state: memoryState() };
  try {
    const route =
      options.webSessions === undefined
        ? standIn(server.url)
        : webSessions(options.guesses ?? "sent");
    const served = Layer.mergeAll(
      options.worker === "served" ? functions : onceConfirmed,
      serve(
        implement(json, options.webSessions ?? throughShop(shop, world.asked))
      ),
      serve(gate.consume),
      slotWatching.layer,
      forgetting,
      watchJob.layer.pipe(Layer.provide(lookerLive))
    ).pipe(
      Layer.provideMerge(route),
      Layer.provide(settings.of({ ...defaults, ...options.settings })),
      Layer.provideMerge(
        testLayer({
          // The agent harness releasing a call a person was asked about.
          caller: { worker: "harness" },
          intercept: options.intercept ?? ((_call, proceed) => proceed),
          name: manifest.name,
          observed:
            options.observed ??
            ((id) => id === onOrderChanged.id || id === onCartUnavailable.id),
          observers: options.observers ?? (() => []),
          onEvent: (event) => {
            world.events.push(event);
          },
          state: world.state,
        })
      )
    );
    const run = Effect.result(effect(world)).pipe(Effect.provide(served));
    return await Effect.runPromise(
      options.at === undefined
        ? run
        : TestClock.setTime(options.at).pipe(
            Effect.andThen(run),
            Effect.provide(TestClock.layer())
          )
    );
  } finally {
    await server.close();
  }
};

export const eventOf = (world: World, action: string) =>
  world.events.filter((event) => event.action === action);

/** Look now, as the schedule would, forgetting when the last look was. */
export const lookNow = remove("last-look").pipe(
  Effect.andThen(call(watchJob.spec, {}))
);

/** approval-gate with receipts, standing in: a person's allow leaves one for exactly that call. */
export const gate = new GateStandIn();
const SESSION = "session-1";

/** Calls as an agent's turn makes them: the harness names its session on each. */
export const fromAgent = { metadata: { __harness_session: SESSION } };

/** A person allows `spec` called with `input`, in this test's agent session unless given. */
export const allow = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  session: string = SESSION
) => {
  gate.allow(spec, input, session);
};

/** A call a person allowed: the gate keeps a receipt, then the harness runs the call. */
export const callApproved = <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) =>
  Effect.suspend(() => {
    allow(spec, input);
    return call(spec, input, fromAgent);
  });

/** A placing a person allowed. */
export const placeApproved = (quote: Quote & { readonly account: string }) =>
  callApproved(placeOrder, quote);

const OAUTH = "/authentication/public/v1/api/oauth";
const BACK = "/m-login-silent-login-redirect.html";
const REDIRECT = `${SITE}${BACK}`;
const LOGIN = "https://login.migros.ch/oauth2/authorize";

/**
 * The pages by which the shop's app signs a customer in again, as the real shop and
 * login.migros.ch answered a visitor on 26 December 2026; with a customer's answers by what the
 * shop's scripts read of them.
 */
export const customerToken = (signedIn = true): Pages => ({
  [BACK]: "",
  [LOGIN]: ({ query }) => ({
    redirect: `${REDIRECT}?${signedIn ? "code=one-use" : "error=login_required"}&state=${query.state}`,
  }),
  [`${OAUTH}/authorize`]: ({ query }) => {
    assert.deepEqual(query, {
      authorizationNotRequired: "true",
      claimType: "LOGIN",
      redirectUri: REDIRECT,
      withLoginPrompt: "false",
    });
    return { json: { url: `${LOGIN}?state=s-1` } };
  },
  [`${OAUTH}/login-success`]: ({ query }) => {
    assert.deepEqual(query, {
      authorizationNotRequired: "true",
      code: "one-use",
      redirectUri: REDIRECT,
      state: "s-1",
    });
    return { json: { accessToken: "Bearer customer-token-1" } };
  },
});
