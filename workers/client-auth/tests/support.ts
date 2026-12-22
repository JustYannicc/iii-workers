// A test worker serving client-auth beside stand-ins for connect's list and the engine's worker
// listing, both read from mutable fixtures so a test can remove, narrow or re-key a client between
// two calls, as a person would on the Connections page.
import { createHash, randomBytes } from "node:crypto";

import { engineClientsList } from "connect/contracts";
import { Effect, Layer } from "effect";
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
  /** Connection id to the name the engine lists it under. */
  workers: Map<string, string>;
}

export const fixture = (clients: Listed[] = []): Fixture => ({
  clients,
  connectAway: false,
  workers: new Map(),
});

const standIns = (state: Fixture) => {
  const clients = implement(engineClientsList, () =>
    Effect.succeed({
      clients: state.clients.map((client) => ({ ...client })),
    })
  );
  const workers = implement(workersList, () =>
    Effect.succeed({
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
  } = {}
) => {
  const events: WideEvent[] = [];
  const caller = options.caller ?? PROXY;
  const worker = serve(
    authenticateLive,
    selfLive,
    checkLive,
    statusLive,
    ...standIns(state)
  ).pipe(
    Layer.provide(
      Layer.succeed(Deployment, {
        grantable: new Set(
          options.grantable ?? ["secrets::lend::ask", "secrets::lend::get"]
        ),
        proxy: "proxy" in options ? options.proxy : PROXY,
      })
    ),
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
