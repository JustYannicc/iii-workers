// The worker's functions on a test worker, with a stand-in for the secrets worker and an HTTP
// client that answers from a table instead of a proxy. Every request it sees is recorded.
import assert from "node:assert/strict";

import { Effect, Layer, Option, Redacted, Schema, Tracer } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import type { Mutable } from "effect/Types";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import type { deviceQueue } from "iii-effect-adapters/testing/device-notice";

import {
  removeAccountLive,
  setEnabledLive,
  SignInCompletion,
  signInCancelLive,
  signInFinishLive,
  signInStartLive,
  signInStatusLive,
} from "../src/account-actions.ts";
import { AccountChanges } from "../src/account-changes.ts";
import {
  claudeAccountsDescribeLive,
  claudeAccountsListLive,
  codexAccountsDescribeLive,
  codexAccountsListLive,
  OwnerReadings,
} from "../src/account-owners.ts";
import { AccountEmails } from "../src/accounts.ts";
import { balanceShares } from "../src/balance-contract.ts";
import type { SharesOfVendor } from "../src/balance-contract.ts";
import {
  balanceApplyLive,
  balanceExplainLive,
  balanceSharesLive,
} from "../src/balance-handlers.ts";
import { balanceRunLive } from "../src/balance-run.ts";
import type { BalanceValues } from "../src/balance-settings.ts";
import { SHARES_ID, balanceDefaults } from "../src/balance-settings.ts";
import { balanceStoreLayer } from "../src/balance-store.ts";
import { BalanceTriggers } from "../src/balance-triggers.ts";
import {
  capacityRunwayLive,
  capacitySampleLive,
} from "../src/capacity-handlers.ts";
import { capacityDefaults } from "../src/capacity-settings.ts";
import { capacityStoreLayer } from "../src/capacity-store.ts";
import { AllowedDestinations } from "../src/destinations.ts";
import { DialReadings } from "../src/dial-readings.ts";
import {
  BalanceRules,
  HistoryCaFile,
  HistoryFile,
  HistoryIdKey,
  HistoryIdSecretName,
  HistoryPricesUrl,
} from "../src/environment.ts";
import { present } from "../src/fields.ts";
import {
  accountsListLive,
  modelsListLive,
  statusLive,
  usageReadLive,
} from "../src/handlers.ts";
import { ManagementKeys } from "../src/management.ts";
import { GivenNotes } from "../src/resets-note.ts";
import type { OwnFile, ResetNotes } from "../src/resets-note.ts";
import {
  ResetLooks,
  resetsAllowLive,
  resetsUsedLive,
  resetUseWhenEmptyLive,
} from "../src/resets-when-empty.ts";
import { resetsListLive, resetUseLive } from "../src/resets.ts";
import { settings } from "../src/settings.ts";
import type { Instance } from "../src/settings.ts";
import {
  historyStatusLive,
  usageAccountsLive,
  usageForecastLive,
  usageOverviewLive,
  usageSeriesLive,
  usageSourceLive,
} from "../src/usage/history-handlers.ts";
import { historyDefaults } from "../src/usage/history-settings.ts";
import { HistoryStore } from "../src/usage/history-store.ts";
import {
  HistoryJobs,
  historyStartupLayer,
  historySyncLive,
} from "../src/usage/history-sync.ts";
import { FIXTURE_NOW } from "./fixtures.ts";

export const KEY = "test-management-key-value";

export const emailCallers = [
  { caller: "browser:models", seesEmail: true },
  { caller: "harness", seesEmail: false },
  // Every call through the mcp-apps door is an agent's, a view's among them.
  { caller: "mcp-apps", seesEmail: false },
  { caller: null, seesEmail: false },
] as const;

const PRIVATE = [
  "@example.com",
  "sk-the-api-key-itself",
  "acct-secret-id",
  "/data/auths/",
  KEY,
];

const inMemory = <A>(first: A): OwnFile<A> => {
  let kept = first;
  return {
    read: Effect.sync(() => kept),
    write: (next) =>
      Effect.sync(() => {
        kept = next;
      }),
  };
};
/** The gateway's own notes for its resets, kept in memory. */
export const noteInMemory = (allowed = false): ResetNotes => ({
  allowed: inMemory(allowed),
  days: inMemory({}),
});

export const assertNothingPrivate = (text: string) => {
  for (const fragment of PRIVATE) {
    assert.equal(text.includes(fragment), false, `${fragment} leaked`);
  }
};

export const tagOf = async (answer: Promise<{ readonly _tag: string }>) => {
  const result = await answer;
  return result._tag;
};

export interface Seen {
  readonly authorization: string | undefined;
  /** The JSON body the request carried, parsed; undefined for none. */
  readonly body: unknown;
  readonly method: string;
  readonly url: URL;
}

const jsonBody = (body: { readonly _tag: string }): unknown =>
  body._tag === "Uint8Array" &&
  "body" in body &&
  body.body instanceof Uint8Array
    ? JSON.parse(new TextDecoder().decode(body.body))
    : undefined;

/**
 * An answer by path under /v0/management/ or by
 * `<METHOD> <path>` for one method only: a status, a JSON body, headers; a broken connection; or
 * none at all.
 */
export type Answer =
  | {
      readonly status?: number;
      readonly body: unknown;
      readonly headers?: Record<string, string>;
      /** Seconds of the test's clock before it comes. */
      readonly after?: number;
    }
  | {
      readonly status?: number;
      /** The body as it is, in pieces of a few bytes. */
      readonly text: string;
    }
  | "silent"
  | "unreachable";

const inPieces = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (let at = 0; at < bytes.length; at += 5) {
        controller.enqueue(bytes.slice(at, at + 5));
      }
      controller.close();
    },
  });
};

const resolve = defineFunction({
  description: "Stand-in for the secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

export const instance: Instance = {
  labels: {},
  managementKey: "secret://TEST_MANAGEMENT_KEY",
  name: "main",
  url: "https://proxy.example.com",
};

/** The secret a reference names, as a list. */
const namesIn = (ref?: string) =>
  ref === undefined ? [] : [ref.slice("secret://".length)];

export const harness = (
  answers: Readonly<Record<string, Answer>>,
  options: {
    readonly instances?: readonly Instance[];
    readonly weeklyReservePercent?: number;
    readonly caller?: string | null;
    readonly destinations?: Effect.Success<typeof AllowedDestinations>;
    readonly balance?: Partial<BalanceValues>;
    readonly state?: MemoryState;
    readonly respond?: (request: Seen) => Answer | undefined;
    readonly ruleFailure?: { readonly code: string; readonly message: string };
    readonly balanceTriggers?: BalanceTriggers["Service"];
    readonly ruleVendors?: readonly SharesOfVendor[];
    readonly secret?: (ref: string) => string;
    /** The code the secrets worker refuses every key with. */
    readonly secretFailure?: string;
    readonly history?: Partial<
      typeof historyDefaults &
        Pick<typeof settings.schema.Type, "timeZone" | "usageCovers">
    >;
    readonly historyCaFile?: string | undefined;
    readonly historyIdSecretName?: string | undefined;
    /** Wrongly list the history id secret among the keys the history destination may receive. */
    readonly historyIdSecretListed?: boolean | undefined;
    readonly historyFile?: string;
    readonly pricesUrl?: string;
    readonly balanceRules?: readonly string[];
    readonly startHistory?: boolean;
    readonly now?: () => number;
    /** The gateway's own note for its resets; without it one that allows none. */
    readonly resetNote?: ResetNotes;
    /** What sees every span of the worker and its calls. */
    readonly tracer?: Tracer.Tracer;
    /** iii's notify worker, where the test has one. */
    readonly notify?: ReturnType<typeof deviceQueue>["layer"];
  } = {}
) => {
  const {
    historyFile = ":memory:",
    pricesUrl = "https://prices.example.com/api.json",
  } = options;
  const seen: Seen[] = [];
  const events: WideEvent[] = [];
  let resolves = 0;
  const changes = new Map<string, number>();
  const client = HttpClient.make((request, url) => {
    const received = {
      authorization: request.headers.authorization,
      body: jsonBody(request.body),
      method: request.method,
      url,
    };
    seen.push(received);
    const path = url.pathname.replace("/v0/management/", "");
    const answer =
      options.respond?.(received) ??
      answers[`${request.method} ${path}`] ??
      answers[path];
    if (answer === "unreachable") {
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request }),
        })
      );
    }
    if (answer === "silent") {
      return Effect.never;
    }
    if (answer !== undefined && "text" in answer) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(inPieces(answer.text), { status: answer.status ?? 200 })
        )
      );
    }
    const response = Response.json(answer?.body ?? { error: "not found" }, {
      headers: { ...answer?.headers },
      status: answer === undefined ? 404 : (answer.status ?? 200),
    });
    const answered = Effect.succeed(
      HttpClientResponse.fromWeb(request, response)
    );
    return answer?.after === undefined
      ? answered
      : Effect.delay(answered, `${answer.after} seconds`);
  });
  const config = {
    ...historyDefaults,
    ...capacityDefaults,
    ...present({ weeklyReservePercent: options.weeklyReservePercent }),
    caps: [],
    timeZone: "UTC",
    ...options.history,
    balance: { ...balanceDefaults, ...options.balance },
    connectSeconds: 10,
    instances: options.instances ?? [instance],
    listen: "",
    requestSeconds: 5,
    streamIdleSeconds: 120,
    streamTotalMinutes: 25,
  };
  const own = serve(
    statusLive,
    accountsListLive,
    claudeAccountsDescribeLive,
    claudeAccountsListLive,
    codexAccountsDescribeLive,
    codexAccountsListLive,
    modelsListLive,
    usageReadLive,
    setEnabledLive,
    removeAccountLive,
    signInStartLive,
    signInFinishLive,
    signInStatusLive,
    signInCancelLive,
    resetsListLive,
    resetUseLive,
    resetUseWhenEmptyLive,
    resetsUsedLive,
    resetsAllowLive,
    balanceSharesLive,
    ...(options.balance?.rule === undefined || options.ruleVendors === undefined
      ? []
      : [
          implement({ ...balanceShares, id: options.balance.rule }, () =>
            Effect.succeed({ vendors: options.ruleVendors ?? [] })
          ),
        ]),
    balanceApplyLive,
    balanceExplainLive,
    balanceRunLive,
    historyStatusLive,
    historySyncLive,
    usageAccountsLive,
    usageForecastLive,
    usageOverviewLive,
    usageSeriesLive,
    usageSourceLive,
    capacityRunwayLive,
    capacitySampleLive,
    implement(resolve, ({ ref }) =>
      Effect.sync(() => {
        resolves += 1;
        return { name: ref, value: options.secret?.(ref) ?? KEY };
      })
    )
  );
  const functions =
    options.notify === undefined ? own : Layer.merge(own, options.notify);
  const workerOptions: Mutable<NonNullable<Parameters<typeof testLayer>[0]>> =
    {};
  if (options.state !== undefined) {
    workerOptions.state = options.state;
  }
  if (options.caller !== null) {
    workerOptions.caller = { worker: options.caller ?? "gateway" };
  }
  const allowed =
    options.destinations ??
    new Map(
      config.instances.map(({ name, url, managementKey, history }) => {
        const management = {
          origin: new URL(url).origin,
          secrets: [managementKey.slice("secret://".length)],
        };
        if (history !== undefined) {
          return [
            name,
            {
              management,
              history: {
                origin: new URL(history.url).origin,
                secrets: [
                  ...namesIn(history.adminKey),
                  ...(options.historyIdSecretName !== undefined &&
                  options.historyIdSecretListed === true
                    ? [options.historyIdSecretName]
                    : []),
                ],
              },
            },
          ];
        }
        return [name, { management }];
      })
    );
  const layer = (
    options.startHistory === true
      ? historyStartupLayer.pipe(Layer.provide(functions))
      : functions
  ).pipe(
    Layer.provide(HistoryJobs.layer),
    Layer.provide(HistoryStore.layer),
    Layer.provide(SignInCompletion.layer),
    Layer.provide(
      Layer.succeed(HistoryIdKey)(
        options.historyIdSecretName === undefined
          ? Redacted.make(Buffer.alloc(32, 1))
          : undefined
      )
    ),
    Layer.provide(
      Layer.succeed(HistoryIdSecretName)(options.historyIdSecretName)
    ),
    Layer.provide(Layer.succeed(HistoryCaFile)(options.historyCaFile)),
    Layer.provide(Layer.succeed(AllowedDestinations)(allowed)),
    Layer.provide(Layer.succeed(HistoryPricesUrl)(pricesUrl)),
    Layer.provide(Layer.succeed(HistoryFile)(historyFile)),
    Layer.provide(
      Layer.succeed(BalanceRules)(
        new Set(
          options.balanceRules ?? [
            SHARES_ID,
            ...(options.balance?.rule === undefined
              ? []
              : [options.balance.rule]),
          ]
        )
      )
    ),
    Layer.provide(
      Layer.succeed(BalanceTriggers)(
        options.balanceTriggers ?? {
          nudge: () => Effect.void,
          request: () => Effect.void,
        }
      )
    ),
    Layer.provide(
      Layer.mergeAll(
        balanceStoreLayer,
        OwnerReadings.layer,
        Layer.succeed(ResetLooks)(new Map()),
        Layer.succeed(GivenNotes)(
          Option.some(options.resetNote ?? noteInMemory())
        )
      )
    ),
    Layer.provide(
      Layer.merge(DialReadings.layer, Layer.succeed(AccountChanges)(changes))
    ),
    Layer.provide(capacityStoreLayer),
    Layer.provide(ManagementKeys.layer),
    Layer.provide(Layer.succeed(AccountEmails)(new Map())),
    Layer.provide(Layer.succeed(HttpClient.HttpClient)(client)),
    Layer.provide(settings.of(config)),
    Layer.provideMerge(
      testLayer({
        ...workerOptions,
        name: "gateway",
        intercept: ({ functionId }, proceed) => {
          if (
            functionId === resolve.id &&
            options.secretFailure !== undefined
          ) {
            return Effect.fail(
              new CallFailed({
                code: options.secretFailure,
                functionId,
                message: "",
              })
            );
          }
          return functionId === options.balance?.rule &&
            options.ruleFailure !== undefined
            ? Effect.fail(
                new CallFailed({ functionId, ...options.ruleFailure })
              )
            : proceed;
        },
        onEvent: (event) => {
          events.push(event);
        },
      })
    ),
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.suspend(() => TestClock.setTime(options.now?.() ?? FIXTURE_NOW))
      ).pipe(Layer.provideMerge(TestClock.layer()))
    )
  );
  /** Runs calls against one worker, so state such as a refused key carries from one to the next. */
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(
        Effect.provide(layer),
        Effect.withTracer(options.tracer ?? Tracer.nativeTracer)
      )
    );
  /** What the one-time fetch runs on, a process of its own beside the worker: the same file, proxy and clock. */
  const beside = Layer.mergeAll(
    HistoryStore.layer.pipe(
      Layer.provide(Layer.succeed(HistoryFile)(historyFile))
    ),
    Layer.succeed(HistoryIdKey)(Redacted.make(Buffer.alloc(32, 1))),
    Layer.succeed(AllowedDestinations)(allowed),
    Layer.succeed(HistoryPricesUrl)(pricesUrl),
    Layer.succeed(HttpClient.HttpClient)(client)
  );
  /**
   * The wide events of `action` once `count` of them are in: the sink runs when evlog closes an
   * invocation's event, which the caller's answer does not wait for.
   */
  const eventsOf = async (action: string, count = 1) => {
    const of = () => events.filter((event) => event.action === action);
    await Effect.runPromise(
      waitFor(`${count} ${action} wide event(s)`, () => of().length >= count, {
        seen: () => events.map((event) => event.action),
      })
    );
    return of();
  };
  return {
    beside,
    config,
    layer,
    changes,
    events,
    eventsOf,
    resolved: () => resolves,
    run,
    seen,
  };
};
