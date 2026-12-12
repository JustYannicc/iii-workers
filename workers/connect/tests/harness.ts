// Connect's own services with memory in place of the engine: the token store, the records and
// the announcements. Nothing of connect itself is replaced. The service is in provider.ts.

import {
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  PubSub,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { createLogger } from "evlog";
import { EvlogLogger, memoryState, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { stateKeys, stateList, stateTake } from "iii-effect/state";

import { Announce, PublicUrl, services } from "../src/accounts.ts";
import type { AccountEvent, Service } from "../src/contracts.ts";
import { credentialsLive } from "../src/credentials.ts";
import { oauthLive } from "../src/oauth.ts";
import { defaults, settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { SignIns, signInsLive } from "../src/sign-in.ts";
import { TokenStore, TokenStoreFailed } from "../src/token-store.ts";
import type { Provider } from "./provider.ts";

export const PUBLIC_URL = "http://127.0.0.1:3111";

const Keys = Schema.Struct({ keys: Schema.Array(Schema.String) });

/** The state scopes connect writes. */
export const SCOPES = [
  "connect.services",
  "connect.accounts",
  "connect.defaults",
  "connect.clients",
  "connect.operator-clients",
] as const;
type Scope = (typeof SCOPES)[number];

export interface World {
  /** The token store refuses writes while this is set. */
  storeDown: boolean;
  /** The token store refuses the next write only. */
  failNextWrite: boolean;
  /** How many values the token store has taken. */
  writes: number;
  /** How many times the token store has been read. */
  reads: number;
  /** Report that a name changed in the store, as the store itself would. */
  readonly tell: (name: string) => void;
  readonly secrets: Map<string, string>;
  /** Everything connect keeps in iii's state worker, by scope. */
  readonly records: (scope: Scope) => readonly unknown[];
  /** Drop what connect keeps in these scopes, as an engine that lost its state would. */
  readonly lose: (...scopes: readonly Scope[]) => void;
  readonly events: AccountEvent[];
  readonly layer: ReturnType<typeof makeLayer>;
}

const makeLayer = (
  world: {
    storeDown: boolean;
    failNextWrite: boolean;
    writes: number;
    reads: number;
  },
  changes: PubSub.PubSub<string>,
  secrets: Map<string, string>,
  state: MemoryState,
  events: AccountEvent[],
  changed: Partial<Settings>,
  intercept: Intercept | undefined
) => {
  const store = Layer.succeed(TokenStore, {
    changes: Stream.fromPubSub(changes),
    read: (name) =>
      Effect.sync(() => {
        world.reads += 1;
        return Option.map(
          Option.fromNullishOr(secrets.get(name)),
          Redacted.make
        );
      }),
    remove: (name) =>
      Effect.sync(() => {
        secrets.delete(name);
      }),
    write: (name, value, expected) =>
      Effect.suspend(() => {
        if (world.storeDown || world.failNextWrite) {
          world.failNextWrite = false;
          return Effect.fail(
            new TokenStoreFailed({
              operation: "save a sign-in",
              reason: "down",
            })
          );
        }
        const current = Option.fromNullishOr(secrets.get(name));
        const same = Option.match(expected, {
          onNone: () => Option.isNone(current),
          onSome: (wanted) => Option.contains(current, Redacted.value(wanted)),
        });
        if (same) {
          secrets.set(name, Redacted.value(value));
          world.writes += 1;
        }
        return Effect.succeed(same);
      }),
  });
  const base = Layer.mergeAll(
    store,
    // iii's state worker in memory: connect's records go through the same calls as on an engine.
    testLayer(intercept === undefined ? { state } : { intercept, state }),
    Layer.succeed(Announce, {
      send: (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
    }),
    Layer.succeed(PublicUrl, { get: Effect.succeed(PUBLIC_URL) }),
    settings.of({ ...defaults, ...changed }),
    FetchHttpClient.layer,
    Layer.sync(EvlogLogger, () => createLogger())
  );
  return signInsLive.pipe(
    Layer.provideMerge(credentialsLive),
    Layer.provideMerge(oauthLive),
    Layer.provideMerge(base)
  );
};

/** Runs around every call connect sends to the engine, as `testLayer` takes it. */
export type Intercept = NonNullable<
  NonNullable<Parameters<typeof testLayer>[0]>["intercept"]
>;

export const makeWorld = (
  changed: Partial<Settings> = {},
  /** Stands in front of the engine's functions, to make them answer as a busy engine might. */
  intercept?: Intercept
): World => {
  const secrets = new Map<string, string>();
  const state = memoryState();
  const events: AccountEvent[] = [];
  const world = { failNextWrite: false, reads: 0, storeDown: false, writes: 0 };
  const changes = Effect.runSync(PubSub.unbounded<string>());
  const ask = (functionId: string, payload: unknown): unknown =>
    state(functionId, payload)?.value;
  return Object.assign(world, {
    events,
    layer: makeLayer(
      world,
      changes,
      secrets,
      state,
      events,
      changed,
      intercept
    ),
    lose: (...scopes: readonly Scope[]) => {
      for (const scope of scopes) {
        for (const key of Schema.decodeUnknownSync(Keys)(
          ask(stateKeys.id, { scope })
        ).keys) {
          ask(stateTake.id, { key, scope });
        }
      }
    },
    records: (scope: Scope) =>
      Schema.decodeUnknownSync(Schema.Array(Schema.Unknown))(
        ask(stateList.id, { scope })
      ),
    secrets,
    tell: (name: string) => {
      Effect.runSync(PubSub.publish(changes, name));
    },
  });
};

/** Run effects against one world; its services are built once and kept until `close`. */
export const open = (world: World) => {
  const runtime = ManagedRuntime.make(world.layer);
  return {
    close: async () => {
      await runtime.dispose();
    },
    run: runtime.runPromiseExit,
  };
};

/** Sign `account` in at the provider the way a person's browser would. */
export const connect = (
  provider: Provider,
  account: string,
  service: Service = provider.service,
  turnOn: readonly string[] = []
) =>
  Effect.gen(function* connectAccount() {
    yield* services.set(service.id, service);
    const signIns = yield* SignIns;
    const url = yield* signIns.begin(service, account, turnOn);
    return yield* signIns.finish(provider.consent(url));
  });
