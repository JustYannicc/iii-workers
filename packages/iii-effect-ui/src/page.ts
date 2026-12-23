// A page's state as Effect atoms. `consoleRuntime` runs Effects against the console tab's engine
// client; `query` reads a function and reads it again whenever a function it names runs (in this
// tab or anywhere else), as iii's useWorkerLive does; `action` calls a function when asked.
import type { ExtensionIii } from "@iii-dev/console-ui";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { AtomRegistry } from "effect/reactivity/AtomRegistry";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { call, IIIWorker } from "iii-effect/client";
import type { CallOptions, ObserveSource } from "iii-effect/client";
import { CallFailed } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";

import { consoleWorker } from "./console.ts";

/** The console tab's engine client; `ConsolePage` sets it from `host.iii`. */
export const consoleClient = Atom.make<ExtensionIii | undefined>(
  undefined
).pipe(Atom.keepAlive);

class NoConsoleClientError extends Error {
  override readonly name = "NoConsoleClientError";
  override readonly message =
    "the page's atoms ran outside ConsolePage, so there is no engine client to call through";
}

/** `IIIWorker` over the console tab's client, or a defect when there is none. */
const workerOf = (iii: ExtensionIii | undefined) =>
  iii === undefined
    ? Layer.effect(IIIWorker, Effect.die(new NoConsoleClientError()))
    : consoleWorker(iii);

/** Runs a page's Effects with `IIIWorker` over the console tab's client. */
export const consoleRuntime = Atom.runtime((get) =>
  workerOf(get(consoleClient))
);

/**
 * The person coming back to this tab, as a source beside functions: for what changes in another tab
 * and is told by no function, such as a sign-in another worker runs.
 */
export const tabReturn = { tab: "return" } as const;

/** What a query re-reads on: a function, by its contract or id, a full observer source, or tabReturn. */
export type Source =
  | { readonly id: string }
  | string
  | ObserveSource
  | typeof tabReturn;

/** The functions among `sources`, as the console observes them. */
const functionsOf = (sources: readonly Source[]): readonly ObserveSource[] =>
  sources.flatMap((source) => {
    if (typeof source === "string") {
      return [{ function_id: source }];
    }
    if ("tab" in source) {
      return [];
    }
    return ["function_id" in source ? source : { function_id: source.id }];
  });

const REGISTRATION = {
  description: "Tells a console page that a function it watches ran.",
  request_format: {},
  response_format: {},
};

/** What the fallback needs of `window` and `document`, so this module types without the DOM. */
interface Listenable {
  readonly addEventListener: (type: string, listener: () => void) => void;
  readonly removeEventListener: (type: string, listener: () => void) => void;
  readonly hidden?: boolean;
}

const listenable = (value: unknown): value is Listenable =>
  typeof value === "object" &&
  value !== null &&
  "addEventListener" in value &&
  typeof value.addEventListener === "function" &&
  "removeEventListener" in value &&
  typeof value.removeEventListener === "function";

// Focus and visibilitychange within this of each other are one return to the tab.
const RETURN_WINDOW_MS = 1000;

interface Tab {
  readonly doc: Listenable;
  readonly win: Listenable;
}

/** The browser's window and document; none outside a browser (a test), where no tab is hidden. */
const browserTab = (): Tab | undefined => {
  const win: unknown = Reflect.get(globalThis, "window");
  const doc: unknown = Reflect.get(globalThis, "document");
  return listenable(win) && listenable(doc) ? { doc, win } : undefined;
};

/** The tab a page is in, asked when a watcher starts; a test hands in one of its own. */
export const BrowserTab = Context.Reference<() => Tab | undefined>(
  "iii-effect-ui/BrowserTab",
  { defaultValue: () => browserTab }
);

/**
 * Runs `returned` when the person comes back to the tab: when it is shown again and, with `focus`,
 * when its window is focused.
 */
const onReturn = ({ doc, win }: Tab, returned: () => void, focus: boolean) => {
  const visible = () => {
    if (doc.hidden !== true) {
      returned();
    }
  };
  return Effect.acquireRelease(
    Effect.sync(() => {
      if (focus) {
        win.addEventListener("focus", visible);
      }
      doc.addEventListener("visibilitychange", visible);
      return () => {
        win.removeEventListener("focus", visible);
        doc.removeEventListener("visibilitychange", visible);
      };
    }),
    (remove) => Effect.sync(remove)
  );
};

/**
 * 16 random bytes as hex. Not `crypto.randomUUID`: browsers offer it only on secure pages, and
 * iii's console is often reached over plain http on a private network.
 */
const randomId = () => Hex.encode(crypto.getRandomValues(new Uint8Array(16)));

/** The least time between two re-reads: the first change is told at once, the rest together. */
const PACE = "1 second";
/** After a reconnect the engine hears again what this tab observes; a change until then is read here. */
const SETTLES_AFTER = "2 seconds";

/** Something may have changed. */
interface Signal {
  readonly count: number;
  /** The connection was away: a read under way may never be answered, so it starts again. */
  readonly back: boolean;
}

/**
 * When what `sources` say may have changed, at most once a second and never while the tab is hidden:
 * a burst is one signal at once and one for the rest, and what is held back while the tab is hidden
 * is one signal when it is shown. Not `paced`, each change is a signal at once. With `reconnects`,
 * so is the connection coming back: the engine tells an observer that is away nothing later.
 */
const signals = (
  sources: readonly Source[],
  {
    paced,
    reconnects,
  }: { readonly paced: boolean; readonly reconnects: boolean }
): Stream.Stream<Signal, never, IIIWorker> =>
  Stream.callback<Signal, never, IIIWorker>((queue) =>
    Effect.gen(function* watchSignals() {
      const worker = yield* IIIWorker;
      const clock = yield* Clock.Clock;
      const tab = (yield* BrowserTab)();
      const told = yield* Queue.sliding<undefined>(1);
      let count = 0;
      let back = false;
      /** Whether a second has passed since the last signal. */
      let open = true;
      /** Whether something changed since it. */
      let due = false;
      let lastReturn = Number.NEGATIVE_INFINITY;
      // Told in the call that changed something, not a turn later.
      const tell = () => {
        if (!open || !due || tab?.doc.hidden === true) {
          return;
        }
        open = !paced;
        due = false;
        Queue.offerUnsafe(queue, { back, count });
        back = false;
        Queue.offerUnsafe(told, undefined);
      };
      const changed = (away: boolean) => {
        count += 1;
        back ||= away;
        due = true;
        tell();
      };
      const functions = functionsOf(sources);
      const observed =
        functions.length > 0 &&
        (yield* observeCalls(functions, () => {
          changed(false);
        }));
      const returns = !observed || functions.length < sources.length;
      const cameBack = () => {
        // Coming back to the tab fires both events; one read is enough.
        const now = clock.currentTimeMillisUnsafe();
        if (returns && now - lastReturn > RETURN_WINDOW_MS) {
          lastReturn = now;
          changed(false);
          return;
        }
        tell();
      };
      if (tab !== undefined) {
        yield* onReturn(tab, cameBack, returns);
      }
      yield* (reconnects ? worker.reconnects : Stream.empty).pipe(
        Stream.runForEach(() =>
          Effect.gen(function* reconnected() {
            changed(true);
            yield* Effect.sleep(SETTLES_AFTER);
            changed(false);
          })
        ),
        Effect.forkScoped
      );
      for (;;) {
        yield* Queue.take(told);
        yield* Effect.sleep(PACE);
        open = true;
        tell();
      }
    })
  );

/** How changes are followed. */
export interface PaceOptions {
  /**
   * False for a page with a pace of its own: each change is told at once, and a read that failed is
   * left to the page to make again.
   */
  readonly paced?: boolean;
}

/**
 * Counts what may have changed while it runs: the calls of `sources`, told at most once a second
 * unless `paced` is false, held while the tab is hidden and told when it is shown. With no sources,
 * or when the console refuses to observe one, it also counts the times the person comes back to the
 * tab, as iii's useWorkerLive does; with no sources it registers nothing with the engine.
 */
export const changes = (
  sources: readonly Source[],
  { paced = true }: PaceOptions = {}
): Stream.Stream<number, never, IIIWorker> =>
  signals(sources, { paced, reconnects: false }).pipe(
    Stream.map(({ count }) => count)
  );

/**
 * Observe `sources` while the scope lives, handing `onCall` what each call returned (an event
 * function returns its event); whether the console agreed to all of them. One it refuses leaves
 * the others observed. `signals` and `events` are both this.
 */
export const observeCalls = (
  sources: readonly ObserveSource[],
  onCall: (payload: unknown) => void
) =>
  Effect.gen(function* observeSources() {
    const worker = yield* IIIWorker;
    // Unique per tab: every page bundles its own copy of this module, so a counter is not.
    const id = `iii-effect-ui::changed::${randomId()}`;
    yield* worker.register(
      id,
      async (payload) => {
        onCall(payload);
        await Promise.resolve();
      },
      REGISTRATION
    );
    const agreed = yield* Effect.all(
      sources.map((source) =>
        worker.observe(source, id, {}).pipe(
          Effect.tapError((refused) =>
            Effect.logWarning("the console refused to observe", refused)
          ),
          Effect.isSuccess
        )
      )
    );
    return agreed.every(Boolean);
  });

/** How long after a read without an answer it is tried again: longer each time, then every half minute. */
const RETRY_FIRST_MS = 5000;
const RETRY_MOST_MS = 30_000;
/** A reconnect reads twice within seconds; only what comes after those two is a wait of its own. */
const RECONNECT_READS = 2;
/**
 * How many reads in a row may go without an answer after a reconnect before the page says so: about
 * a quarter of a minute, in which a worker that starts with the engine is back.
 */
const QUIET_READS = 4;

/** Ends when the tab is shown: at once where it is, or where there is no tab. */
const untilShown = Effect.gen(function* waitForTab() {
  const tab = (yield* BrowserTab)();
  if (tab?.doc.hidden !== true) {
    return;
  }
  const shown = yield* Deferred.make<boolean>();
  yield* onReturn(
    tab,
    () => {
      Deferred.doneUnsafe(shown, Effect.succeed(true));
    },
    false
  );
  yield* Deferred.await(shown);
}).pipe(Effect.scoped);

type Read<A, E> = (
  get: Atom.AtomContext
) => Effect.Effect<A, E, AtomRegistry | IIIWorker | Scope.Scope>;

/** What a read's outcome means for reading again. */
interface Outcomes<A, E> {
  /** Whether a failure is no answer at all: one the function itself gives is its answer. */
  readonly unanswered: (cause: Cause.Cause<E>) => boolean;
  /** Whether an answer has everything: one that has not is shown, and asked for again. */
  readonly complete: (answer: A) => boolean;
}

const kept = <A, E>(
  read: Read<A, E>,
  refreshOn: readonly Source[],
  paced: boolean,
  { complete, unanswered }: Outcomes<A, E>
): Atom.Atom<AsyncResult.AsyncResult<A, E>> => {
  const changed = consoleRuntime.atom(
    signals(refreshOn, { paced, reconnects: true })
  );
  const current = consoleRuntime.atom(read);
  /** The connection came back and nothing was answered since: the worker may not be up yet. */
  const settling = Atom.make(false);
  /** How many reads in a row are to be made again. */
  const missed = Atom.make(0);
  const retry = consoleRuntime.atom((get) => {
    const times = get(missed);
    if (times === 0) {
      return Effect.void;
    }
    const waits = Math.max(
      0,
      times - (get.once(settling) ? RECONNECT_READS : 1)
    );
    return Effect.sleep(
      Math.min(RETRY_FIRST_MS * 2 ** waits, RETRY_MOST_MS)
    ).pipe(
      Effect.andThen(untilShown),
      Effect.andThen(
        Effect.sync(() => {
          if (!get.once(current).waiting) {
            get.refresh(current);
          }
        })
      )
    );
  });
  const keeper = Atom.make((get) => {
    let again = false;
    get.mount(retry);
    get.subscribe(changed, (signal) => {
      if (!AsyncResult.isSuccess(signal)) {
        return;
      }
      if (signal.value.back) {
        get.set(settling, true);
      } else if (get.once(current).waiting) {
        again = true;
        return;
      }
      again = false;
      get.refresh(current);
    });
    get.subscribe(current, (result) => {
      if (result.waiting) {
        return;
      }
      let readAgain = false;
      if (AsyncResult.isSuccess(result)) {
        get.set(settling, false);
        readAgain = !complete(result.value);
      } else if (AsyncResult.isFailure(result)) {
        // Some functions say "not up yet" as a failure of their own.
        readAgain = get.once(settling) || (paced && unanswered(result.cause));
      }
      get.set(missed, readAgain ? get.once(missed) + 1 : 0);
      if (again) {
        again = false;
        get.refresh(current);
      }
    });
  });
  return Atom.transform(current, (get) => {
    get.mount(keeper);
    const result = get(current);
    const quiet = get(settling) && get(missed) < QUIET_READS;
    return quiet && AsyncResult.isFailure(result) && unanswered(result.cause)
      ? Option.match(result.previousSuccess, {
          onNone: () => result,
          onSome: (last) => AsyncResult.waiting(last),
        })
      : result;
  });
};

/** How `live` reads again. */
export interface LiveOptions<A> extends PaceOptions {
  /**
   * Whether an answer has everything it was asked for. One that has not is shown, and asked for
   * again as after a failed read.
   */
  readonly complete?: (answer: A) => boolean;
}

/**
 * A read as an atom that keeps itself current: it reads again when one of `refreshOn` runs and when
 * the tab's connection comes back, as `changes` paces it. What it observes outlives each read, so no
 * change falls between two of them. A change during a read waits for it and is read after: a read
 * that is slower than the changes still ends. A read that fails is made again, after five seconds
 * and then less often, while the tab is shown. After a reconnect the last answer stays shown for the
 * first few of those, and then the failure is. Refreshing it reads again at once.
 */
export const live = <A, E>(
  read: Read<A, E>,
  refreshOn: readonly Source[],
  { complete = () => true, paced = true }: LiveOptions<A> = {}
): Atom.Atom<AsyncResult.AsyncResult<A, E>> =>
  kept(read, refreshOn, paced, { complete, unanswered: () => true });

/** A query's input read from other atoms. */
type Reader<I> = (get: Atom.AtomContext) => I;

// A function's input is a struct, never a function, so a function here is a reader.
const isReader = <I>(input: I | Reader<I>): input is Reader<I> =>
  typeof input === "function";

/**
 * A function's output as an atom: `AsyncResult` of its output or its typed failures. It reads
 * again as `live` does when one of `refreshOn` runs (without `refreshOn`, when the person comes back
 * to the tab); while it does, the last output stays shown (`waiting`). `input` may read other atoms
 * (`(get) => ({ name: get(name) })`): it reads again when they change, with the same watcher.
 * `options` are `call`'s, such as `timeout` (the console's default without it), and `paced`. A
 * failure the contract types is the function's answer, and is read again by itself only after a
 * reconnect, when it may mean "not up yet". Define queries once, at module level or in an `Atom.family`, not while rendering.
 */
export const query = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I | Reader<I>,
  refreshOn: readonly Source[] = [],
  { paced = true, ...options }: CallOptions & PaceOptions = {}
): Atom.Atom<AsyncResult.AsyncResult<O, E | CallFailed>> => {
  // With nothing to observe, the person's return is all there is to read again on.
  const sources = refreshOn.length === 0 ? [tabReturn] : refreshOn;
  return kept(
    (get) => call(contract, isReader(input) ? input(get) : input, options),
    sources,
    paced,
    {
      complete: () => true,
      unanswered: (cause) =>
        Option.match(Cause.findErrorOption(cause), {
          onNone: () => true,
          onSome: (failure) => failure instanceof CallFailed,
        }),
    }
  );
};

/**
 * One call, now, through the console tab's client `client` (an atom reads it with
 * `get(consoleClient)`): for code that runs outside an atom's read, such as a flow driven by
 * timers and clicks. It resolves with the output, and rejects with the contract's typed failure
 * or `CallFailed`, as `call` fails. An atom whose value is a call's result is `query` or `action`.
 */
export const callNow = async <I, O, E>(
  client: ExtensionIii | undefined,
  contract: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions = {}
): Promise<O> =>
  await Effect.runPromise(
    call(contract, input, options).pipe(Effect.provide(workerOf(client)))
  );

/**
 * Calling a function as an atom: set it with the input, read its last `AsyncResult`. `options`
 * are `call`'s, such as `timeout`.
 */
export const action = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  options: CallOptions = {}
) => consoleRuntime.fn<I>()((input) => call(contract, input, options));
