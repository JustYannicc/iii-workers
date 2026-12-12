// The worker on a test engine: every function served, the test browser driving the stand-in
// site, sessions in memory, a stand-in for iii's secrets worker, and the events it raised.
import { Effect, Layer, Option, Schema } from "effect";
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

import manifest from "../package.json" with { type: "json" };
import {
  changedLive,
  checkLive,
  forgetLive,
  listAccountsLive,
  signInLive,
  sweepDue,
} from "../src/account-functions.ts";
import { downloadLive, jsonLive } from "../src/calls.ts";
import { discoverLive, discoveriesLive } from "../src/discovery.ts";
import { registerLive, runLive } from "../src/functions.ts";
import { Operator } from "../src/owners.ts";
import { paceWith } from "../src/pace.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { memorySessions } from "../src/store.ts";
import type { Saved } from "../src/store.ts";
import { fakeBrowser } from "./fake-browser.ts";
import { fakeSecrets } from "./secrets.ts";

/** The hourly keep-alive's sweep, run now: for tests only, as the cron worker would run it. */
export const sweepNow = defineFunction({
  description: "Runs the keep-alive's sweep once.",
  id: "web-sessions::sweep-now",
  input: Schema.Struct({}),
  output: Schema.Struct({ checked: Schema.Int, unroutable: Schema.Int }),
});

// The stand-in site runs on this machine, as the operator allows for tests and proofs.
process.env.WEB_SESSIONS_ALLOW_LOOPBACK = "1";

export const defaults: Settings = {
  keep_alive_hours: 12,
  max_steps: 60,
  most_download_megabytes: 10,
  most_wait_ms: 30_000,
  pace_ms: 250,
  routes: {},
  sign_in_minutes: 1,
};

export const harness = (
  options: {
    readonly vault?: Readonly<Record<string, string>>;
    readonly settings?: Partial<Settings>;
  } = {}
) => {
  const browser = fakeBrowser();
  const sessions = memorySessions();
  const events: WideEvent[] = [];
  const vault = new Map(Object.entries(options.vault ?? {}));
  const worker = serve(
    runLive,
    jsonLive,
    downloadLive,
    registerLive,
    listAccountsLive,
    signInLive,
    checkLive,
    forgetLive,
    changedLive,
    discoverLive,
    discoveriesLive,
    implement(sweepNow, () => sweepDue.pipe(Effect.orDie))
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        browser.layer,
        sessions,
        // Tests run below the floor to stay quick; the worker itself never does.
        paceWith(0),
        // The test layer names every caller by its own name: it is the stand-in's worker, pinned
        // as the owner of the stand-in site, and an account manager as Connect would be.
        Layer.succeed(Operator)({
          managers: [manifest.name, "connect"],
          owners: { "stand-in": manifest.name },
        }),
        settings.of({ ...defaults, ...options.settings })
      )
    ),
    Layer.provideMerge(
      testLayer({
        intercept: fakeSecrets(vault),
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  // Called from inside an invocation, as a worker on the engine calls: the test layer names the
  // caller by its own name, so the sites a test registers belong to that name.
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      Effect.result(asWorker(effect)).pipe(Effect.provide(worker))
    );
  return { browser, events, kept: sessions.kept, run, worker };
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
    within: undefined,
  });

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
