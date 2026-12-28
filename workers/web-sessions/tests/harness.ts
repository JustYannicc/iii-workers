// The worker on a test engine: every function served, the test browser driving the stand-in
// site, sessions in memory, a stand-in for iii's secrets worker, and the events it raised.
import assert from "node:assert/strict";

import { Effect, Layer, Option, Schema, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  CurrentInvocation,
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { CallFailed } from "iii-effect/contract";

import {
  changedLive,
  checkLive,
  forgetLive,
  listAccountsLive,
  signInLive,
  sweepDue,
  sweepEnding,
} from "../src/account-functions.ts";
import { freshNonce } from "../src/approval.ts";
import {
  bringSignInLive,
  confirmBroughtLive,
  dropBroughtLive,
} from "../src/brought.ts";
import { downloadLive, jsonLive } from "../src/calls.ts";
import type { Step } from "../src/contracts.ts";
import { discoverLive, discoveriesLive } from "../src/discovery.ts";
import { forHostLive } from "../src/egress.ts";
import { endSignInLive } from "../src/end-sign-in.ts";
import { registerLive, runLive } from "../src/functions.ts";
import {
  handOverCancelLive,
  handOverOnDoneLive,
  handOverStartLive,
  handOverStatusLive,
  handOversLayer,
} from "../src/hand-over.ts";
import { tellOfKept } from "../src/kept.ts";
import { Operator } from "../src/owners.ts";
import { paceWith } from "../src/pace.ts";
import { listRoutesLive } from "../src/routes-list.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { canSignInLive, continueSignInLive } from "../src/sign-in-ready.ts";
import { signInResultsLayer } from "../src/sign-in-results.ts";
import { siteHostsLive } from "../src/site-hosts.ts";
import type { Approval } from "../src/step-shape.ts";
import { memorySessions, Sessions, StoreFailed } from "../src/store.ts";
import type { Saved } from "../src/store.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { fakeSecrets } from "../src/testing/secrets.ts";
import { discardLive } from "../src/unconfirmed-functions.ts";

/** The hourly keep-alive's sweep, run now: for tests only, as the cron worker would run it. */
export const sweepNow = defineFunction({
  description: "Runs the keep-alive's sweep once.",
  id: "web-sessions::sweep-now",
  input: Schema.Struct({}),
  output: Schema.Struct({ checked: Schema.Int, unroutable: Schema.Int }),
});

/** The job between the hours, run now. */
export const sweepEndingNow = defineFunction({
  description: "Runs the sweep of owed renewals once.",
  id: "web-sessions::sweep-ending-now",
  input: Schema.Struct({}),
  output: Schema.Struct({ checked: Schema.Int, unroutable: Schema.Int }),
});

/** What web-sessions does as it starts, run by a test. */
export const startNow = defineFunction({
  description: "Tells of the kept sign-ins now.",
  id: "web-sessions::start-now",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

// The stand-in site runs on this machine, as the operator allows for tests and proofs.
process.env.WEB_SESSIONS_ALLOW_LOOPBACK = "1";

export const defaults: Settings = {
  keep_alive_hours: 12,
  max_steps: 60,
  missed_check_hours: 1,
  missed_check_most_hours: 6,
  most_download_megabytes: 10,
  most_wait_ms: 30_000,
  pace_ms: 250,
  routes: {},
  sign_in_minutes: 1,
  signed_out_tries: 4,
  signed_out_tries_hours: 24,
};

/**
 * A store whose writes fail while `failing` is set. With `landing`, they are made all the same: the
 * store took them, and its answer was lost.
 */
interface Writes {
  failing: boolean;
  readonly landing?: boolean;
}

/** The sessions in memory, with writes that fail while `writes.failing` is set. */
const failingWrites = (
  sessions: ReturnType<typeof memorySessions>,
  writes: Writes
) =>
  Layer.effect(
    Sessions,
    Effect.gen(function* failing() {
      const kept = yield* Sessions;
      return Sessions.of({
        ...kept,
        write: (site, account, saved, options) =>
          writes.failing
            ? (writes.landing === true
                ? kept.write(site, account, saved)
                : Effect.void
              ).pipe(
                Effect.andThen(
                  Effect.fail(
                    new StoreFailed({
                      operation: "write",
                      reason: "the store did not answer",
                    })
                  )
                )
              )
            : kept.write(site, account, saved, options),
      });
    })
  ).pipe(Layer.provide(sessions));

/** Session reads that fail while `failing` is set, as a store that stopped answering. */
const failingReads = (
  sessions: Layer.Layer<Sessions>,
  reads: { failing: boolean }
) =>
  Layer.effect(
    Sessions,
    Effect.gen(function* failing() {
      const kept = yield* Sessions;
      return Sessions.of({
        ...kept,
        read: (site, account) =>
          Effect.suspend(() =>
            reads.failing
              ? Effect.fail(
                  new StoreFailed({
                    operation: "read",
                    reason: "the store did not answer",
                  })
                )
              : kept.read(site, account)
          ),
      });
    })
  ).pipe(Layer.provide(sessions));

/** A call the worker makes to another worker, as the test layer's `intercept` sees it. */
export type Intercepted = Parameters<ReturnType<typeof fakeSecrets>>[0];

/**
 * The settings as a test holds them: the worker reads them as it would iii's, and `change` alters
 * them while a call is running, as a person changing them in iii would.
 */
const heldSettings = (value: Settings) => {
  const built = Effect.runSync(Effect.scoped(Layer.build(settings.of(value))));
  // The one service the layer provides holds the value in a SubscriptionRef; this reads how
  // iii-effect builds `settings.of`, and fails loudly when that changes.
  const ref = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.Struct({ ref: Schema.Unknown }))(
      [...built.mapUnsafe.values()][0]
    )
  )?.ref;
  if (!SubscriptionRef.isSubscriptionRef(ref)) {
    throw new Error("settings.of provides no SubscriptionRef");
  }
  let current = value;
  return {
    change: (patch: Partial<Settings>) => {
      current = { ...current, ...patch };
      Effect.runSync(SubscriptionRef.set(ref, current));
    },
    layer: Layer.succeedContext(built),
  };
};

/** The caller a test's own calls come from, when one is named. */
const callerOf = (
  worker: string | undefined
): { caller?: { worker: string } } =>
  worker === undefined ? {} : { caller: { worker } };

/** The worker the stand-in site belongs to: the shop's service worker, as on an engine. */
export const SHOP = "stand-in-shop";

export const harness = (
  options: {
    readonly browser?: ReturnType<typeof fakeBrowser>;
    readonly sessions?: Layer.Layer<Sessions>;
    readonly secretsDown?: (request: Intercepted) => boolean;
    /** Calls that are never made, and fail as if their worker did not answer. */
    readonly down?: (request: Intercepted) => boolean;
    /** Calls that are made, and whose answer is lost. */
    readonly answerLost?: (request: Intercepted) => boolean;
    readonly vault?: Readonly<Record<string, string>> | Map<string, string>;
    readonly settings?: Partial<Settings>;
    /** Told of every call the worker makes to another worker, before it is answered. */
    readonly onCall?: (request: Intercepted) => void;
    /** While `failing` is set, every session write fails, as a store that stopped answering. */
    readonly writes?: Writes;
    /** While `failing` is set, every session read fails, as a store that stopped answering. */
    readonly reads?: { failing: boolean };
    /** Who a call made from the test comes from (the agent harness, for an approval). */
    readonly caller?: string;
    /** Exact bridge origins the stand-in owner may receive cookies at. */
    readonly handOver?: Readonly<Record<string, readonly string[]>>;
    /** Site owners pinned by the operator, for authorization tests. */
    readonly owners?: Readonly<Record<string, string>>;
    /** Use one controllable clock for both the test call and its worker. */
    readonly testClock?: boolean;
    /** More functions served beside web-sessions': a service's own, a gate stand-in. */
    readonly functions?: Layer.Layer<never, never, IIIWorker>;
  } = {}
) => {
  const browser = options.browser ?? fakeBrowser();
  const sessions = memorySessions();
  const events: WideEvent[] = [];
  const vault =
    options.vault instanceof Map
      ? options.vault
      : new Map(Object.entries(options.vault ?? {}));
  const held = heldSettings({ ...defaults, ...options.settings });
  const secrets = fakeSecrets(vault);
  const clock = options.testClock === true ? TestClock.layer() : Layer.empty;
  const stored =
    options.writes === undefined
      ? sessions
      : failingWrites(sessions, options.writes);
  const sessionLayer =
    options.reads === undefined ? stored : failingReads(stored, options.reads);
  const worker = serve(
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
    bringSignInLive,
    confirmBroughtLive,
    dropBroughtLive,
    checkLive,
    forgetLive,
    discardLive,
    changedLive,
    discoverLive,
    discoveriesLive,
    forHostLive,
    handOverStartLive,
    handOverStatusLive,
    handOverCancelLive,
    handOverOnDoneLive,
    implement(sweepNow, () => sweepDue.pipe(Effect.orDie)),
    implement(sweepEndingNow, () => sweepEnding.pipe(Effect.orDie)),
    implement(startNow, () => tellOfKept.pipe(Effect.orDie, Effect.as({})))
  ).pipe(
    Layer.merge(options.functions ?? Layer.empty),
    Layer.provideMerge(
      Layer.mergeAll(
        browser.layer,
        signInResultsLayer,
        handOversLayer,
        options.sessions ?? sessionLayer,
        // Tests run below the floor to stay quick; the worker itself never does.
        paceWith(0),
        // The test layer names every caller by its own name: it is the stand-in shop's worker,
        // which owns the stand-in site as its service worker would, and an account manager as
        // Connect would be.
        Layer.succeed(Operator)({
          handOver: options.handOver ?? {},
          managers: [SHOP, "connect"],
          owners: { "stand-in": SHOP, ...options.owners },
        }),
        held.layer,
        clock
      )
    ),
    Layer.provideMerge(
      testLayer({
        ...callerOf(options.caller),
        intercept: (request, proceed) => {
          options.onCall?.(request);
          if (
            options.down?.(request) === true ||
            (request.functionId === "secrets::resolve" &&
              options.secretsDown?.(request) === true)
          ) {
            return Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId: request.functionId,
                message: "timed out",
              })
            );
          }
          const answered = secrets(request, proceed);
          return options.answerLost?.(request) === true
            ? answered.pipe(
                Effect.andThen(
                  Effect.fail(
                    new CallFailed({
                      code: "TIMEOUT",
                      functionId: request.functionId,
                      message: "timed out",
                    })
                  )
                )
              )
            : answered;
        },
        name: SHOP,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  // Called from inside an invocation, as a worker on the engine calls: the test layer names the
  // caller by its own name, so the sites a test registers belong to that name.
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof worker>>,
    caller = SHOP
  ) => {
    const invocation = Effect.result(asWorker(effect, caller)).pipe(
      Effect.provide(worker)
    );
    return await Effect.runPromise(invocation);
  };
  return {
    browser,
    change: held.change,
    events,
    kept: sessions.kept,
    keptBeside: sessions.keptBeside,
    unconfirmed: sessions.unconfirmed,
    vault,
    run,
    worker,
  };
};

/** Runs an effect as a call from inside an invocation of a worker named `worker`. */
export const asWorker = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  worker = "stand-in-shop"
) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId: "stand-in-shop::test",
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

/**
 * An account as listed after a check that could not finish: as it was, and said to miss its checks.
 * What it is without that comes back, to compare with what it was before.
 */
export const missing = <A extends { readonly check_missed?: unknown }>(
  account: A | undefined
) => {
  assert.ok(account !== undefined, "the account is listed");
  assert.notEqual(account.check_missed, undefined, "its checks are missed");
  const { check_missed: _missed, ...rest } = account;
  return rest;
};

export const savedOf = (kept: Map<string, Saved>, key: string) => kept.get(key);

/**
 * What `look` answers once `done` holds, for what the worker does in the background after a call
 * has returned; iii-effect's `waitFor` does the waiting and names `what` if it never comes.
 */
export const until = <A, E, R>(
  what: string,
  look: Effect.Effect<A, E, R>,
  done: (a: A) => boolean
): Effect.Effect<A, never, R> =>
  Effect.gen(function* poll() {
    const context = yield* Effect.context<R>();
    let seen = Option.none<A>();
    yield* waitFor(
      what,
      look.pipe(
        Effect.map((a) => {
          seen = Option.some(a);
          return done(a);
        }),
        Effect.provideContext(context),
        Effect.orDie
      ),
      { seen: () => Option.getOrUndefined(seen) }
    );
    // waitFor returned, so `done` held for the value it saw last.
    return yield* Option.match(seen, {
      onNone: () => Effect.die(new Error(`nothing seen for ${what}`)),
      onSome: Effect.succeed,
    });
  });

/**
 * The approval a run's own answer would make, computed here for tests of web-sessions itself:
 * the digest of what each preview read, for these steps and words. A service worker never does
 * this; it builds the approval from the facts a person approved, with the kit's approvedWrite.
 */
export const approvalFrom = (
  _site: string,
  shown: {
    readonly account: string;
    readonly results: Readonly<Record<string, Schema.Json>>;
  },
  steps: readonly Step[],
  _write: string,
  owner = SHOP
): Approval => {
  const previews = steps.filter((step) => step.do === "preview");
  const shows = Object.fromEntries(
    previews.map((step) => [step.as, shown.results[step.as] ?? null])
  );
  const sends = previews.some(
    (step) => step.recipient !== undefined || step.published !== undefined
  );
  return {
    account: shown.account,
    arguments: shows,
    contract: {
      id: `${owner}::write`,
      on_behalf: sends ? "sends" : "spends",
    },
    nonce: freshNonce(),
    shows,
  };
};
