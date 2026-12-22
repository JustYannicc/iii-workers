// A test worker serving client-auth beside stand-ins for connect's list and the engine's worker
// listing, both read from mutable fixtures so a test can remove, narrow or re-key a client between
// two calls, as a person would on the Connections page.
import { createHash, randomBytes } from "node:crypto";

import { engineClientsList } from "connect/contracts";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { workersList } from "../src/callees.ts";
import { Deployment } from "../src/deployment.ts";
import {
  authenticateLive,
  checkLive,
  selfLive,
  statusLive,
} from "../src/handlers.ts";

export const PROXY = "rbac-proxy-clients";

/** A key as connect makes one, and the digest connect keeps of it. */
export const newKey = () => {
  const key = randomBytes(32).toString("hex");
  return {
    bearer: `Bearer ${key}`,
    digest: createHash("sha256").update(key, "ascii").digest("hex"),
    key,
  };
};

export interface Listed {
  digest: string;
  functions: string[];
  id: string;
  scope?: { account: string; service: string }[];
}

export interface Fixture {
  clients: Listed[];
  /** connect answers nothing while this is set. */
  connectAway: boolean;
  /** The lookup that says it was `asked` and never answers. */
  silent?: { asked: Deferred.Deferred<true>; id: string };
  /** Connection id to the name the engine lists it under. */
  workers: Map<string, string>;
}

export const fixture = (clients: Listed[] = []): Fixture => ({
  clients,
  connectAway: false,
  workers: new Map(),
});

const standIns = (state: Fixture) => {
  /** Nothing to wait for, but for the silent lookup. */
  const answering = (id: string) => {
    const { silent } = state;
    return silent?.id === id
      ? Deferred.succeed(silent.asked, true).pipe(Effect.andThen(Effect.never))
      : Effect.void;
  };
  const clients = implement(engineClientsList, () =>
    Effect.as(answering(engineClientsList.id), {
      clients: state.clients.map((client) => ({ ...client })),
    })
  );
  const workers = implement(workersList, () =>
    Effect.as(answering(workersList.id), {
      workers: [...state.workers].map(([id, name]) => ({ id, name })),
    })
  );
  return state.connectAway ? [workers] : [clients, workers];
};

export const run = async <A, E>(
  state: Fixture,
  effect: Effect.Effect<A, E, IIIWorker>,
  options: {
    readonly caller?: string | undefined;
    readonly grantable?: readonly string[];
    readonly proxy?: string | undefined;
    /**
     * The clock client-auth and the call run on. Never the stand-ins: closing waits on a clock for
     * a silent one, and a test's stands still by then.
     */
    readonly clock?: Layer.Layer<never>;
  } = {}
) => {
  const events: WideEvent[] = [];
  const caller = options.caller ?? PROXY;
  const clientAuth = serve(
    authenticateLive,
    selfLive,
    checkLive,
    statusLive
  ).pipe(
    Layer.provide(
      Layer.succeed(Deployment, {
        grantable: new Set(
          options.grantable ?? ["secrets::lend::ask", "secrets::lend::get"]
        ),
        proxy: "proxy" in options ? options.proxy : PROXY,
      })
    ),
    Layer.provideMerge(options.clock ?? Layer.empty)
  );
  const worker = Layer.merge(clientAuth, serve(...standIns(state))).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { worker: caller },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

/** The call while the lookup `id` stays silent: whether it waited 4.999 s, and its end at 5 s. */
export const runSilent = async <A, E>(
  state: Fixture,
  id: string,
  effect: Effect.Effect<A, E, IIIWorker>,
  caller: string
) => {
  const asked = Deferred.makeUnsafe<true>();
  let waited = false;
  const { result } = await run(
    { ...state, silent: { asked, id } },
    Effect.gen(function* timed() {
      const calling = yield* Effect.forkChild(effect);
      yield* Deferred.await(asked);
      yield* TestClock.adjust("4999 millis");
      waited = calling.pollUnsafe() === undefined;
      yield* TestClock.adjust("1 millis");
      return yield* Fiber.join(calling);
    }),
    { caller, clock: TestClock.layer() }
  );
  return { result, waited };
};
