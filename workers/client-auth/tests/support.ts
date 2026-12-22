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
import type { Limit } from "../src/clients.ts";
import { Deployment } from "../src/deployment.ts";
import { parseGrantable } from "../src/grantable.ts";
import {
  authenticateLive,
  checkLive,
  refuseObserverLive,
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

/** A limit to one repository of one account, changed by `change`. */
export const limit = (change: Partial<Limit> = {}): Limit => ({
  account: "3f2b8c1d-5a6e-4f70-8b9c-0d1e2f3a4b5c",
  host: "gitlab.example.com",
  repositories: ["group/project"],
  service: "gitlab",
  ...change,
});

export interface Listed {
  digest: string;
  functions: string[];
  id: string;
  limits?: Limit[];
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
  const clients = implement(engineClientsList, ({ supports_limits: limited }) =>
    Effect.as(answering(engineClientsList.id), {
      // As connect does: a client with limits only for a caller that says it enforces them.
      clients: state.clients
        .filter((client) => client.limits === undefined || limited === true)
        .map((client) => ({ ...client })),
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
    /** As the deployment's file lists them. */
    readonly grantable?: Parameters<typeof JSON.stringify>[0];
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
    refuseObserverLive,
    statusLive
  ).pipe(
    Layer.provide(
      Layer.succeed(Deployment, {
        grantable: parseGrantable(
          JSON.stringify(
            options.grantable ?? ["secrets::lend::ask", "secrets::lend::get"]
          )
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
