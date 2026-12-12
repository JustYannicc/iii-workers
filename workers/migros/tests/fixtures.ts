// The worker's functions on a test worker, talking over HTTP to a fresh stand-in shop, with the
// wide events they leave. `today` pins the stand-in's calendar so slots are the same every run.
import { Effect, Layer } from "effect";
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

import manifest from "../package.json" with { type: "json" };
import { placeOrder, watchJob } from "../src/contracts.ts";
import type { Quote } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { webSessions } from "../src/migros/web-sessions.ts";
import type { Route } from "../src/route.ts";
import { standIn } from "../src/route.ts";
import { settings } from "../src/settings.ts";
import { remove } from "../src/store.ts";
import { lookerLive } from "../src/watch.ts";
import { serveShop } from "../stand-in/serve.ts";
import { makeShop } from "../stand-in/shop.ts";
import type { Shop } from "../stand-in/shop.ts";

export const TODAY = "2099-06-01";
export const SLOT = "d-20990602-14";
export const PICKUP = "p-20990602-10";

export const defaults = {
  paceMillis: 2000,
  quoteMinutes: 10,
  searchLimit: 20,
  watch: true,
  watchAccounts: [] as string[],
  watchMinutes: 15,
};

export interface World {
  readonly shop: Shop;
  readonly events: WideEvent[];
  readonly state: MemoryState;
}

export const withShop = async <A, E>(
  effect: (world: World) => Effect.Effect<A, E, IIIWorker | Route>,
  options: {
    readonly shop?: Shop;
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
  } = {}
) => {
  const shop = options.shop ?? makeShop({ today: TODAY });
  const server = await serveShop(shop);
  gate.clear();
  const world: World = { events: [], shop, state: memoryState() };
  try {
    const route =
      options.webSessions === undefined ? standIn(server.url) : webSessions;
    const served = Layer.mergeAll(
      functions,
      options.webSessions === undefined
        ? Layer.empty
        : serve(implement(json, options.webSessions)),
      serve(gate.consume),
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
          onEvent: (event) => {
            world.events.push(event);
          },
          state: world.state,
        })
      )
    );
    return await Effect.runPromise(
      Effect.result(effect(world)).pipe(Effect.provide(served))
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
export const placeApproved = (quote: Quote & { readonly account?: string }) =>
  callApproved(placeOrder, quote);
