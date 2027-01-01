// Connect's own services with memory in place of the engine: the token store, the records and
// the announcements. Nothing of connect itself is replaced. The service is in provider.ts.

import { createHash } from "node:crypto";

import {
  Context,
  Effect,
  Layer,
  Logger,
  ManagedRuntime,
  Option,
  PubSub,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { createLogger } from "evlog";
import {
  CurrentInvocation,
  EvlogLogger,
  memoryState,
  testLayer,
} from "iii-effect";
import type { MemoryState, TestLayerOptions } from "iii-effect";
import {
  stateGet,
  stateKeys,
  stateList,
  stateSet,
  stateTake,
} from "iii-effect/state";

import {
  AccountRecord,
  Announce,
  keyOf,
  PublicUrl,
  services,
} from "../src/accounts.ts";
import { amazonSignInsLive } from "../src/amazon-sign-in.ts";
import { amazonLayer } from "../src/amazon.ts";
import { attemptsLive } from "../src/attempts.ts";
import { CallingWorker } from "../src/calling-worker.ts";
import type { AccountEvent, linkNewKey, Service } from "../src/contracts.ts";
import { credentialsLive } from "../src/credentials.ts";
import { declaredAttemptsLive } from "../src/declared-attempts.ts";
import { inUseLayer } from "../src/declared-use.ts";
import { deviceSignInsLive } from "../src/device-sign-in.ts";
import { discoveryLive } from "../src/discovered.ts";
import { tokenStoreFailed } from "../src/failures.ts";
import { gitHubCliLayer } from "../src/github-cli.ts";
import { gitHubSignInsLive } from "../src/github-sign-in.ts";
import { gitHubTokensLive } from "../src/github-tokens.ts";
import { identityCenterLayer } from "../src/identity-center.ts";
import { KEY_NAME } from "../src/kept-sign-ins.ts";
import { lastAnswersLayer } from "../src/last-answers.ts";
import { oauthLive } from "../src/oauth.ts";
import { Operator } from "../src/operator.ts";
import { pinSignInsLive } from "../src/pin-sign-in.ts";
import { refusalsLive } from "../src/refused-registrations.ts";
import { say } from "../src/said.ts";
import { SelfFetch } from "../src/self-fetch.ts";
import { defaults, settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { sharedAnswersLayer } from "../src/shared-answers.ts";
import { signInTabsLayer } from "../src/sign-in-here.ts";
import { SignIns, signInsLive } from "../src/sign-in.ts";
import { rolesLive } from "../src/signed.ts";
import { stepSignInsLayer } from "../src/steps-sign-ins.ts";
import { stockConnectionsLayer } from "../src/stock-connections.ts";
import { TokenStoreFailed } from "../src/token-store-failed.ts";
import { tokenStoreLayer } from "../src/token-store.ts";
import type { StoredMark } from "../src/token-store.ts";
import { tailscaleConfigurationLayer } from "../src/web-sign-in.ts";
import type { Provider } from "./provider.ts";

/** A writable copy of a read-only shape, filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export const PUBLIC_URL = "http://127.0.0.1:3111";

/** How long a callback waits for its tab's browser in tests: short, so a slow browser is quick to show. */
export const TAB_ARRIVES_TEST_MS = 300;

/** The page's own form as a browser sends it: a POST carrying connect's exact Origin. */
export const POSTED = {
  headers: {
    origin: new URL(PUBLIC_URL).origin,
    "sec-fetch-site": "same-origin",
  },
  method: "POST",
};

/** Whether a call to iii's state worker names this state scope. */
export const inScope = (scope: string) =>
  Schema.is(Schema.Struct({ scope: Schema.Literal(scope) }));

const Keys = Schema.Struct({ keys: Schema.Array(Schema.String) });

/** The state scopes connect writes. */
export const SCOPES = [
  "connect.services",
  "connect.refused-registrations",
  "connect.accounts",
  "connect.agents-way",
  "connect.defaults",
  "connect.names",
  "connect.declared-copies",
  "connect.declared-places",
  "connect.clients",
  "connect.sign-ins",
  "connect.operator-clients",
  "connect.oauth-clients",
  "connect.key-bindings",
  "connect.inputs-kept",
  "connect.secret-answers",
  "connect.suite-sign-ins",
  "connect.step-services",
  "connect.step-accounts",
  "connect.told",
  "connect.told-over",
  "connect.vault-copies",
  "connect.limits-low",
  "connect.limits-over",
] as const;
type Scope = (typeof SCOPES)[number];

export interface World {
  /** The token store refuses writes while this is set. */
  storeDown: boolean;
  /** The token store refuses reads while this is set, as one whose backend is away would. */
  readsDown: boolean;
  /** Names the token store answers nothing for, not even a failure. */
  readonly hangs: Set<string>;
  /** Names the token store refuses to read, as a store failing on one would. */
  readonly refuseReads: Set<string>;
  /** Names whose value the store cannot read while it still says who may, as a slow backend does. */
  readonly refuseValues: Set<string>;
  /** Names of which the store does not say what is there, as one that does not answer. */
  readonly refuseMarks: Set<string>;
  /** Names the store refuses to write, as it does when it cannot answer. */
  readonly refuseWrites: Set<string>;
  /**
   * Names the store keeps for other workers only: it refuses connect their value as iii's secrets
   * worker does, SECRET_FORBIDDEN, which access tells apart from a store that could not answer.
   */
  readonly forbidden: Set<string>;
  /** The token store refuses to list what it holds while this is set. */
  listsDown: boolean;
  /** The token store refuses the next write only. */
  failNextWrite: boolean;
  /** The token store keeps what the next write brings, and its answer is lost. */
  loseNextAnswer: boolean;
  /** Runs while the token store is deleting a name, before that is done: a slow backend. */
  whileRemoving: ((name: string) => Effect.Effect<void>) | undefined;
  /** Runs after the token store deleted a name, as what happens right after would. */
  afterRemove: ((name: string) => void) | undefined;
  /** Runs after a write landed, as what happens right after would. */
  afterWrite: ((name: string) => void) | undefined;
  /** Runs as a write arrives, before the store looks at the name: what someone else wrote first. */
  beforeWrite: ((name: string) => void) | undefined;
  /** Names connect left to one other worker, which alone may read them since. */
  readonly handedOver: Map<string, string>;
  /** Names whose readers the token store refuses to set, as a store failing on one would. */
  readonly refuseReaders: Set<string>;
  /** Names the token store refuses to delete, as a store failing on one would. */
  readonly refuseRemoves: Set<string>;
  /**
   * connect has no manager token to show the store, which then refuses to delete a name nothing is
   * stored under, as iii's secrets worker does.
   */
  noManagerToken: boolean;
  /** How many values the token store has taken, connect's own key aside. */
  writes: number;
  /** How many times the token store has been read. */
  reads: number;
  /** The workers besides connect that were let read each name. */
  readonly readersOf: Map<string, readonly string[]>;
  /** Secrets that name no reader, so anything may read them, as on a store that checks nothing. */
  readonly openSecrets: Set<string>;
  /** Report that a name changed in the store, as the store itself would. */
  readonly tell: (name: string) => void;
  readonly secrets: Map<string, string>;
  /** Everything connect keeps in iii's state worker, by scope. */
  readonly records: (scope: Scope) => readonly unknown[];
  /** Drop what connect keeps in these scopes, as an engine that lost its state would. */
  readonly lose: (...scopes: readonly Scope[]) => void;
  /**
   * Change a stored account at once and outside any call, as another writer would between two of
   * connect's writes: what `change` answers is written, and `undefined` removes the account.
   */
  readonly changeAccount: (
    service: string,
    account: string,
    change: (stored: AccountRecord) => AccountRecord | undefined
  ) => void;
  readonly events: AccountEvent[];
  readonly layer: ReturnType<typeof makeLayer>;
}

/** What the token store stand-in reads and changes of the world. */
type StoreWorld = Pick<
  World,
  | "whileRemoving"
  | "afterRemove"
  | "afterWrite"
  | "beforeWrite"
  | "handedOver"
  | "refuseReaders"
  | "refuseRemoves"
  | "noManagerToken"
  | "loseNextAnswer"
  | "failNextWrite"
  | "readersOf"
  | "openSecrets"
  | "reads"
  | "storeDown"
  | "readsDown"
  | "hangs"
  | "refuseReads"
  | "refuseValues"
  | "refuseMarks"
  | "refuseWrites"
  | "forbidden"
  | "listsDown"
  | "writes"
>;

/**
 * Who calls, as the invocation gives it and says of its connection: the in-memory engine has no
 * connections to look up. A handler a test runs outside any invocation is run by connect itself.
 */
const callerByName = Layer.succeed(CallingWorker, {
  now: Effect.gen(function* callingNow() {
    const invocation = yield* CurrentInvocation;
    if (invocation === undefined) {
      return { _tag: "worker", name: "connect" } as const;
    }
    const name = invocation.caller?.worker ?? "";
    // A test that says nothing of the connection means the worker of that name.
    const recognition = yield* (
      invocation.recognised ?? Effect.succeed("recognised" as const)
    );
    if (recognition === "unanswered") {
      return { _tag: "unknown" } as const;
    }
    return name === "" || recognition !== "recognised"
      ? ({ _tag: "nobody" } as const)
      : ({ _tag: "worker", name } as const);
  }),
});

const FIRST_MADE = Date.parse("2026-12-26T12:00:00.000Z");

/**
 * What the store holds, and when each was made: another time each, as nothing keeps its time. It stays a
 * plain map for a test that compares it: what notes the time is no part of it.
 */
const keptSecrets = () => {
  const secrets = new Map<string, string>();
  const madeAt = new Map<string, string>();
  const keep = secrets.set.bind(secrets);
  let made = 0;
  Object.defineProperty(secrets, "set", {
    value: (name: string, value: string) => {
      if (!secrets.has(name)) {
        made += 1;
        madeAt.set(name, new Date(FIRST_MADE + made * 1000).toISOString());
      }
      return keep(name, value);
    },
  });
  return { madeAt, secrets };
};
type Kept = ReturnType<typeof keptSecrets>;

const makeLayer = (
  world: StoreWorld,
  changes: PubSub.PubSub<string>,
  { madeAt, secrets }: Kept,
  state: MemoryState,
  events: AccountEvent[],
  changed: WorldOptions,
  intercept: Intercept | undefined
) => {
  const { readersOf } = world;
  const cannotSay = Effect.fail(
    new TokenStoreFailed({
      operation: "list who may read the secrets",
      reason: "down",
    })
  );
  const store = tokenStoreLayer({
    changes: Stream.fromPubSub(changes),
    read: (name) =>
      Effect.suspend(() => {
        world.reads += 1;
        if (world.hangs.has(name)) {
          return Effect.never;
        }
        if (world.forbidden.has(name)) {
          return Effect.fail(
            tokenStoreFailed("read a sign-in", say("token-store.read-denied"))
          );
        }
        return world.readsDown ||
          world.refuseReads.has(name) ||
          world.refuseValues.has(name)
          ? Effect.fail(
              new TokenStoreFailed({
                operation: "read a sign-in",
                reason: "down",
              })
            )
          : Effect.succeed(
              Option.map(Option.fromNullishOr(secrets.get(name)), Redacted.make)
            );
      }),
    access: (name) =>
      Effect.suspend(() => {
        if (world.readsDown || world.refuseReads.has(name)) {
          return Effect.fail(
            new TokenStoreFailed({
              operation: "read a sign-in",
              reason: "down",
            })
          );
        }
        if (!secrets.has(name)) {
          return Effect.succeed("absent" as const);
        }
        return Effect.succeed(
          world.forbidden.has(name)
            ? ("forbidden" as const)
            : ("readable" as const)
        );
      }),
    // As iii's secrets worker keeps them: readers set when a secret is made, gone with it.
    readersOf: (name) =>
      Effect.suspend(() =>
        world.readsDown
          ? cannotSay
          : Effect.succeed(
              secrets.has(name)
                ? Option.some(readersOf.get(name) ?? [])
                : Option.none<readonly string[]>()
            )
      ),
    // A secret a test put in the store without readers is connect's alone, unless it is open.
    soleReader: (name) =>
      Effect.suspend(() =>
        world.readsDown
          ? cannotSay
          : Effect.succeed(
              secrets.has(name) &&
                !world.openSecrets.has(name) &&
                (readersOf.get(name) ?? []).length === 0
            )
      ),
    readersUnder: (prefix) =>
      Effect.suspend(() =>
        world.listsDown
          ? Effect.fail(
              new TokenStoreFailed({
                operation: "list who may read the secrets",
                reason: "down",
              })
            )
          : Effect.sync(() =>
              [...secrets.keys()].flatMap((name) =>
                name.startsWith(prefix)
                  ? [{ name, readers: readersOf.get(name) ?? [] }]
                  : []
              )
            )
      ),
    setReaders: (name, readers) =>
      Effect.suspend(() => {
        if (world.storeDown || world.refuseReaders.has(name)) {
          return Effect.fail(
            new TokenStoreFailed({
              operation: "set who may read a secret",
              reason: "down",
            })
          );
        }
        if (!secrets.has(name)) {
          return Effect.succeed(false);
        }
        readersOf.set(name, readers);
        return Effect.succeed(true);
      }),
    handOver: (name, reader) =>
      Effect.suspend(() => {
        if (world.storeDown || world.refuseReaders.has(name)) {
          return Effect.fail(
            new TokenStoreFailed({
              operation: "set who may read a secret",
              reason: "down",
            })
          );
        }
        if (!secrets.has(name)) {
          return Effect.succeed(false);
        }
        world.handedOver.set(name, reader);
        world.forbidden.add(name);
        readersOf.set(name, [reader]);
        return Effect.succeed(true);
      }),
    // A fingerprint that names nothing of the value, and changes with it; the time is the secret's own.
    markOf: (name) =>
      Effect.suspend(() => {
        const value = secrets.get(name);
        return world.readsDown || world.refuseMarks.has(name)
          ? cannotSay
          : Effect.succeed(
              value === undefined
                ? Option.none<StoredMark>()
                : Option.some({
                    created_at: madeAt.get(name) ?? "",
                    fingerprint: createHash("sha256")
                      .update(value)
                      .digest("hex")
                      .slice(0, 16),
                  })
            );
      }),
    remove: (name) =>
      Effect.gen(function* remove() {
        yield* world.whileRemoving?.(name) ?? Effect.void;
        const isRefused = world.noManagerToken && !secrets.has(name);
        if (world.storeDown || world.refuseRemoves.has(name) || isRefused) {
          return yield* new TokenStoreFailed({
            operation: "delete a sign-in",
            reason: "down",
          });
        }
        secrets.delete(name);
        readersOf.delete(name);
        if (world.handedOver.delete(name)) {
          world.forbidden.delete(name);
        }
        world.afterRemove?.(name);
      }),
    write: (name, value, expected, readers = []) =>
      Effect.suspend(() => {
        if (
          world.storeDown ||
          world.failNextWrite ||
          world.refuseWrites.has(name)
        ) {
          world.failNextWrite = false;
          return Effect.fail(
            new TokenStoreFailed({
              operation: "save a sign-in",
              reason: "down",
            })
          );
        }
        world.beforeWrite?.(name);
        // As iii's secrets worker does before it compares anything: not for one of its readers alone.
        if (world.forbidden.has(name)) {
          return Effect.fail(
            new TokenStoreFailed({
              operation: "save a sign-in",
              reason: "forbidden",
            })
          );
        }
        const current = Option.fromNullishOr(secrets.get(name));
        const same = Option.match(expected, {
          onNone: () => Option.isNone(current),
          onSome: (wanted) => Option.contains(current, Redacted.value(wanted)),
        });
        if (same) {
          // A secret that was there keeps its readers, whatever the write names.
          if (Option.isNone(current)) {
            readersOf.set(name, readers);
          }
          secrets.set(name, Redacted.value(value));
          // Connect's own key is made with the first sign-in, whatever comes of that one.
          world.writes += name === KEY_NAME ? 0 : 1;
          world.afterWrite?.(name);
        }
        if (world.loseNextAnswer) {
          world.loseNextAnswer = false;
          return Effect.fail(
            new TokenStoreFailed({
              operation: "save a sign-in",
              reason: "down",
            })
          );
        }
        return Effect.succeed(same);
      }),
  });
  const base = Layer.mergeAll(
    store,
    // iii's state worker in memory: connect's records go through the same calls as on an engine.
    testLayer(engineOptions(state, intercept, changed.caller, changed.onEvent)),
    Layer.succeed(Announce, {
      send: (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
    }),
    Layer.succeed(PublicUrl, {
      get: Effect.succeed(changed.public_address ?? PUBLIC_URL),
      tailnet: Effect.succeed(changed.tailnet_url ?? defaults.tailnet_url),
    }),
    Layer.succeed(Operator, {
      agentSignIn: changed.agent_sign_in ?? false,
      allowLogins: changed.allow_logins ?? [],
      consoles: changed.consoles ?? [],
      deliverTo: changed.deliver_to ?? {},
      httpAddress: "http://127.0.0.1:3111",
      httpWorker: "http",
      mcpAdd: "on",
      mcpEndpoint: undefined,
      ownChats: changed.own_chats ?? [],
      ownerReads: changed.owner_reads ?? [],
      senders: changed.senders ?? {},
      signInHereLoopback: changed.sign_in_here_loopback ?? false,
      toolQuestions: false,
      webKeepers: changed.web_keepers ?? ["web-sessions"],
    }),
    callerByName,
    // Nothing fetches the engine's own address unless a test says so.
    Layer.succeed(SelfFetch, {
      check: Effect.succeed(Option.none()),
      last: Effect.succeed(Option.none()),
    }),
    settings.of({ ...defaults, ...settingsOnly(changed) }),
    stepSignInsLayer,
    sharedAnswersLayer,
    inUseLayer,
    lastAnswersLayer,
    stockConnectionsLayer,
    tailscaleConfigurationLayer,
    declaredAttemptsLive,
    attemptsLive,
    refusalsLive,
    FetchHttpClient.layer,
    Layer.sync(EvlogLogger, () => createLogger()),
    changed.onLog === undefined
      ? Layer.empty
      : Logger.layer(
          [
            Logger.make(({ fiber, logLevel, message }) => {
              changed.onLog?.(
                logLevel,
                String(message),
                Context.getOrUndefined(fiber.context, EvlogLogger)
              );
            }),
          ],
          { mergeWithExisting: true }
        )
  );
  return Layer.mergeAll(amazonSignInsLive, gitHubSignInsLive).pipe(
    Layer.provideMerge(gitHubTokensLive),
    Layer.provideMerge(deviceSignInsLive),
    Layer.provideMerge(pinSignInsLive),
    Layer.provideMerge(rolesLive),
    Layer.provideMerge(signInTabsLayer(0, TAB_ARRIVES_TEST_MS)),
    Layer.provideMerge(signInsLive),
    Layer.provideMerge(discoveryLive),
    Layer.provideMerge(credentialsLive),
    Layer.provideMerge(identityCenterLayer(changed.oidc)),
    Layer.provideMerge(amazonLayer(changed.amazon)),
    Layer.provideMerge(oauthLive),
    Layer.provideMerge(gitHubCliLayer(changed.github_cli ?? "/nowhere/gh")),
    Layer.provideMerge(base)
  );
};

/** The in-memory engine connect runs on: its state, what each call meets, and who calls from outside. */
const engineOptions = (
  state: MemoryState,
  intercept: Intercept | undefined,
  caller: { readonly worker: string } | undefined,
  onEvent: TestLayerOptions["onEvent"]
): TestLayerOptions => {
  const options: Mutable<TestLayerOptions> = { name: "connect", state };
  if (onEvent !== undefined) {
    options.onEvent = onEvent;
  }
  if (intercept !== undefined) {
    options.intercept = intercept;
  }
  if (caller !== undefined) {
    options.caller = caller;
  }
  return options;
};

/** Runs around every call connect sends to the engine, as `testLayer` takes it. */
export type Intercept = NonNullable<
  NonNullable<Parameters<typeof testLayer>[0]>["intercept"]
>;

/** Settings to change, and what the operator sets in the environment (CONNECT_*). */
export type WorldOptions = Partial<Settings> & {
  readonly deliver_to?: Readonly<Record<string, readonly string[]>>;
  /** CONNECT_AGENT_SIGN_IN: an account may be signed in once more for agents. */
  readonly agent_sign_in?: boolean;
  readonly allow_logins?: readonly string[];
  /** iii's own chats connect makes a key for (CONNECT_OWN_CHATS). */
  readonly own_chats?: readonly string[];
  /** The addresses iii's console is opened at (CONNECT_CONSOLE_URLS), as consolesFrom reads them. */
  readonly consoles?: readonly string[];
  /** The key services whose own worker may read their key (CONNECT_OWNER_READS). */
  readonly owner_reads?: readonly string[];
  /** The workers besides a service's own that may send as its accounts (CONNECT_SENDERS). */
  readonly senders?: Readonly<Record<string, readonly string[]>>;
  /** CONNECT_SIGN_IN_HERE_LOOPBACK: an http public_url on this machine may carry a sign-in. */
  readonly sign_in_here_loopback?: boolean;
  readonly web_keepers?: readonly string[];
  /** Each wide event of a function served on the stand-in engine. */
  readonly onEvent?: TestLayerOptions["onEvent"];
  /** Each line connect logs, fibers of its own included, with its level. */
  readonly onLog?: (
    level: string,
    message: string,
    /** The wide event the line belongs to. */
    event: typeof EvlogLogger.Service | undefined
  ) => void;
  /** Who calls from outside any invocation: another worker, or the console page (browser:…). */
  readonly caller?: { readonly worker: string };
  /** Where Identity Center's OIDC API is for a region: a stand-in's, in a test. */
  readonly oidc?: (region: string) => string;
  /** GitHub's command line tool (CONNECT_GITHUB_CLI): a stand-in's, in a test. */
  readonly github_cli?: string;
  /** Where Amazon's device API is for a domain: a stand-in's, in a test. */
  readonly amazon?: (domain: string) => string;
  /** The address connect is at, as PublicUrl answers it; the stand-in's own unless given. */
  readonly public_address?: string;
};

const settingsOnly = ({
  agent_sign_in: _agents,
  amazon: _amazon,
  github_cli: _githubCli,
  oidc: _oidc,
  allow_logins: _logins,
  deliver_to: _deliver,
  web_keepers: _keepers,
  own_chats: _ownChats,
  owner_reads: _ownerReads,
  senders: _senders,
  sign_in_here_loopback: _loopback,
  public_address: _publicAddress,
  ...rest
}: WorldOptions): Partial<Settings> => rest;

export const makeWorld = (
  changed: WorldOptions = {},
  /** Stands in front of the engine's functions, to make them answer as a busy engine might. */
  intercept?: Intercept,
  state = memoryState()
): World => {
  const kept = keptSecrets();
  const { secrets } = kept;
  const events: AccountEvent[] = [];
  const world: StoreWorld = {
    whileRemoving: undefined,
    afterRemove: undefined,
    afterWrite: undefined,
    beforeWrite: undefined,
    handedOver: new Map<string, string>(),
    refuseReaders: new Set<string>(),
    refuseRemoves: new Set<string>(),
    noManagerToken: false,
    failNextWrite: false,
    loseNextAnswer: false,
    reads: 0,
    readersOf: new Map<string, readonly string[]>(),
    openSecrets: new Set<string>(),
    storeDown: false,
    readsDown: false,
    hangs: new Set<string>(),
    refuseReads: new Set<string>(),
    refuseValues: new Set<string>(),
    refuseMarks: new Set<string>(),
    refuseWrites: new Set<string>(),
    forbidden: new Set<string>(),
    listsDown: false,
    writes: 0,
  };
  const changes = Effect.runSync(PubSub.unbounded<string>());
  const ask = (functionId: string, payload: unknown): unknown =>
    state(functionId, payload)?.value;
  return Object.assign(world, {
    events,
    layer: makeLayer(world, changes, kept, state, events, changed, intercept),
    changeAccount: (
      service: string,
      account: string,
      change: (stored: AccountRecord) => AccountRecord | undefined
    ) => {
      const at = { key: keyOf(service, account), scope: "connect.accounts" };
      const next = change(
        Schema.decodeUnknownSync(AccountRecord)(ask(stateGet.id, at))
      );
      if (next === undefined) {
        ask(stateTake.id, at);
      } else {
        ask(stateSet.id, {
          ...at,
          value: Schema.encodeSync(AccountRecord)(next),
        });
      }
    },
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

/** A pasted key's answer as the account it connected: a declared one_time key's answer is none. */
export const asAccount = (answer: typeof linkNewKey.output.Type) =>
  "account" in answer
    ? Effect.succeed(answer)
    : Effect.die(new Error("the paste answered no account"));
