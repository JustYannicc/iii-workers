// The worker's functions on a test worker, talking over HTTP to a fresh stand-in shop, with the
// wide events they leave. `today` pins the stand-in's calendar so slots are the same every run.
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, testLayer, memoryState } from "iii-effect";
import type { FunctionSpec, IIIWorker, MemoryState } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { placeOrder, watchJob } from "../src/contracts.ts";
import type { Quote } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import type { PendingRecord } from "../src/gate.ts";
import type { Route } from "../src/route.ts";
import { standIn, waiting } from "../src/route.ts";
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
    readonly route?: "stand-in" | "waiting";
  } = {}
) => {
  const shop = options.shop ?? makeShop({ today: TODAY });
  const server = await serveShop(shop);
  held.length = 0;
  const world: World = { events: [], shop, state: memoryState() };
  try {
    const route = options.route === "waiting" ? waiting : standIn(server.url);
    const served = Layer.mergeAll(
      functions,
      watchJob.layer.pipe(Layer.provide(lookerLive))
    ).pipe(
      Layer.provideMerge(route),
      Layer.provide(settings.of({ ...defaults, ...options.settings })),
      Layer.provideMerge(
        testLayer({
          name: manifest.name,
          // approval-gate, standing in: its inbox is `held`.
          intercept: ({ functionId, payload }, proceed) =>
            functionId === "approval::list-pending"
              ? Effect.succeed({
                  pending: held.filter(
                    (record) => record.session_id === sessionIn(payload)
                  ),
                })
              : proceed,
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

/** The calls approval-gate holds for a person, as `approval::list-pending` lists them. */
export const held: PendingRecord[] = [];
const SESSION = "session-1";
const sessionIn = (payload: unknown): unknown =>
  typeof payload === "object" && payload !== null
    ? Object.entries(payload).find(([key]) => key === "session_id")?.[1]
    : undefined;

/** Calls as an agent's turn makes them: the harness names its session on each. */
export const fromAgent = { metadata: { __harness_session: SESSION } };

let calls = 0;

interface Held {
  /** The function held; checkout's placing unless given. */
  readonly function?: string;
  /** Whose turn it is; this test's agent session unless given. */
  readonly session?: string;
  /** "allow" once a person allowed it; none while it waits for them. */
  readonly decision?: string;
}

/** approval-gate holding a call for a person: its record, with the call's arguments. */
export const hold = (
  quote: { readonly quote: string; readonly total: number },
  options: Held = {}
) => {
  calls += 1;
  const record: PendingRecord = {
    arguments_excerpt: { quote: quote.quote, total: quote.total },
    ...(options.decision === undefined
      ? {}
      : { decision: { outcome: options.decision } }),
    function_call_id: `call-${calls}`,
    function_id: options.function ?? placeOrder.id,
    session_id: options.session ?? SESSION,
  };
  held.push(record);
  return record;
};

/**
 * A call a person allowed: the gate stamps the decision on its record and releases the call,
 * the harness runs it while the gate still holds the record, and the gate deletes the record once
 * the call returns.
 */
export const callApproved = <
  I extends { readonly quote: string; readonly total: number },
  O,
  E,
>(
  spec: FunctionSpec<I, O, E>,
  input: I
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => hold(input, { decision: "allow", function: spec.id })),
    () => call(spec, input, fromAgent),
    (record) =>
      Effect.sync(() => {
        held.splice(held.indexOf(record), 1);
      })
  );

/** A placing a person allowed. */
export const placeApproved = (quote: Quote & { readonly account?: string }) =>
  callApproved(placeOrder, quote);
