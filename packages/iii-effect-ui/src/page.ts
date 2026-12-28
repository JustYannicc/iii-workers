// A page's state as Effect atoms. `consoleRuntime` runs Effects against the console tab's engine
// client; `query` reads a function and reads it again whenever a function it names runs (in this
// tab or anywhere else), as iii's useWorkerLive does; `action` calls a function when asked.
import type { ExtensionIii } from "@iii-dev/console-ui";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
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
import { randomId } from "./random-id.ts";
import {
  clearings,
  makeAnswers,
  noAnswer,
  pageMemory,
  remembering,
  visit,
  withMemory,
} from "./remembered.ts";
import type { Own } from "./remembered.ts";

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

/** Whether a source is a contract that says `observable: false`: iii refuses every observer of it. */
const isUnobservable = (
  source: Source
): source is { readonly id: string; readonly observable: false } =>
  typeof source !== "string" &&
  "observable" in source &&
  source.observable === false;

/**
 * What pages named to be observed although nobody can observe it. A page that runs says so once for
 * each and goes on without it; `iii-effect-ui/testing` makes `found` throw, so the page's test fails.
 */
export const unobservable = {
  found: (id: string) => {
    if (!unobservable.ids.has(id)) {
      unobservable.ids.add(id);
      console.warn(`[iii-ui] ${id} is observable: false, not observed`);
    }
  },
  ids: new Set<string>(),
};

/** The functions among `sources`, as the console observes them. */
export const functionsOf = (
  sources: readonly Source[]
): readonly ObserveSource[] =>
  sources.flatMap((source) => {
    if (typeof source === "string") {
      return [{ function_id: source }];
    }
    if ("tab" in source) {
      return [];
    }
    if (isUnobservable(source)) {
      unobservable.found(source.id);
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
    heard,
    paced,
    reconnects,
  }: {
    /** Told of each call of a source at once, whatever the pace. */
    readonly heard?: () => void;
    readonly paced: boolean;
    readonly reconnects: boolean;
  }
): Stream.Stream<Signal, never, IIIWorker> => {
  // Where the sources are named, so that a refusal points there.
  const functions = functionsOf(sources);
  return Stream.callback<Signal, never, IIIWorker>((queue) =>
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
      const observed =
        functions.length > 0 &&
        (yield* observeCalls(functions, () => {
          heard?.();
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
};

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

/** How a read's last answer is treated, on a page that has a memory. */
interface Remembered<E> {
  /** What the answer is kept under: it names everything the answer depends on. */
  readonly key: (get: Atom.AtomContext) => string;
  readonly keepOutdated: boolean;
  /** The functions that outdate it without being observed. */
  readonly outdatedBy: readonly { readonly id: string }[];
  /** Whether it is kept for the next visit. */
  readonly remember: boolean;
  readonly unavailable: ((failure: E) => boolean) | undefined;
}

const kept = <A, E>(
  read: Read<A, E>,
  refreshOn: readonly Source[],
  paced: boolean,
  { complete, unanswered }: Outcomes<A, E>,
  { keepOutdated, key, outdatedBy, remember, unavailable }: Remembered<E>
): Atom.Atom<AsyncResult.AsyncResult<A, E>> => {
  const answers = makeAnswers<A>(
    functionsOf(refreshOn).map((source) => source.function_id),
    // A call from this tab still outdates the answer where nobody can observe it.
    [...refreshOn.filter(isUnobservable), ...outdatedBy].map(({ id }) => id)
  );
  const changed = consoleRuntime.atom((get) => {
    const memory = get(pageMemory);
    return signals(refreshOn, {
      heard: () => {
        if (memory !== undefined) {
          answers.changed(memory);
        }
      },
      paced,
      reconnects: true,
    });
  });
  const own = Atom.make((): Own => ({
    clearings: 0,
    endedIn: 0,
    key: undefined,
    stamp: 0,
  }));
  /** The read, for the page's memory; none on a page that has none. */
  const readingOf = (get: Atom.AtomContext) => {
    const memory = get(pageMemory);
    return memory === undefined
      ? undefined
      : {
          answers,
          keepOutdated,
          key: key(get),
          memory,
          own: get(own),
          owner: shown,
          remember,
          unavailable:
            unavailable ??
            ((failure: E) =>
              failure instanceof CallFailed && noAnswer(failure)),
          visit: get(visit),
        };
  };
  const current = consoleRuntime.atom((get) => {
    const reading = readingOf(get);
    return reading === undefined ? read(get) : remembering(read(get), reading);
  });
  /** The connection came back and nothing was answered since: the worker may not be up yet. */
  const settling = Atom.make(false);
  /** How many reads in a row are to be made again. */
  const missed = Atom.make(0);
  /** Rises with each change told: a remembered answer on the page may be from before it. */
  const told = Atom.make(0);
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
      get.set(told, signal.value.count);
      if (signal.value.back) {
        get.set(settling, true);
      } else if (get.once(current).waiting) {
        again = true;
        return;
      }
      again = false;
      get.refresh(current);
    });
    // Everything became another thing's: nothing on the page is that thing's until it is read.
    get.subscribe(clearings, () => {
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
  const shown: Atom.Atom<AsyncResult.AsyncResult<A, E>> = Atom.transform(
    current,
    (get) => {
      get.mount(keeper);
      // Asked for before any answer, by a read that is not remembered too: it dates the visit.
      get(visit);
      // Asked of the memory again on a change: a read under way does not begin again for it.
      get(told);
      get(clearings);
      const reading = readingOf(get);
      if (reading?.remember === true) {
        get.addFinalizer(
          answers.use(reading.memory, reading.key, reading.visit)
        );
      }
      const answered = get(current);
      const result =
        reading === undefined ? answered : withMemory(answered, reading);
      const quiet = get(settling) && get(missed) < QUIET_READS;
      return quiet && AsyncResult.isFailure(result) && unanswered(result.cause)
        ? Option.match(result.previousSuccess, {
            onNone: () => result,
            onSome: (last) => AsyncResult.waiting(last),
          })
        : result;
    }
  );
  return shown;
};

/** A query's input read from other atoms. */
type Reader<I> = (get: Atom.AtomContext) => I;

// A function's input is a struct, never a function, so a function here is a reader.
const isReader = <I>(input: I | Reader<I>): input is Reader<I> =>
  typeof input === "function";

/** What takes a read's last answer away, and what does not. */
export interface LastAnswerOptions<E> {
  /**
   * Whether a failure only says that it could not be read just now, so the last answer stays shown,
   * dated. Any other is an answer, a refusal or a missing sign-in among them: it clears what was
   * there. `noAnswer` unless said; one of a read's own says it with that:
   * `(failure) => noAnswer(failure) || failure instanceof StoreAway`.
   */
  readonly unavailable?: (failure: E | CallFailed) => boolean;
  /**
   * Whether the page goes on showing its answer, dated, when it hears of a change and the read after
   * it gets none. Yes unless `false`, for a figure that says nothing once the change was made.
   */
  readonly keepOutdated?: boolean;
  /**
   * Functions whose calls from this tab may change the answer, though the page does not read again
   * on them: one whose event it reads on instead, one that takes a pasted secret, which nobody may
   * observe, or one that opens a sign-in that ends later. An answer from before such a call ended is
   * not shown on the next visit.
   */
  readonly outdatedBy?: readonly { readonly id: string }[];
}

/** How `live` reads again. */
export interface LiveOptions<A, E = never>
  extends PaceOptions, LastAnswerOptions<E> {
  /**
   * Whether an answer has everything it was asked for. One that has not is shown, and asked for
   * again as after a failed read.
   */
  readonly complete?: (answer: A) => boolean;
  /**
   * The name its last answer is kept under for the person's next visit to the page, with everything
   * the answer depends on in it. Without one nothing is kept: a read of one's own may carry the
   * state of a sign-in, which must never come from memory.
   */
  readonly remember?: string | ((get: Atom.AtomContext) => string);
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
  {
    complete = () => true,
    keepOutdated = true,
    outdatedBy = [],
    paced = true,
    remember,
    unavailable,
  }: LiveOptions<A, E> = {}
): Atom.Atom<AsyncResult.AsyncResult<A, E>> =>
  kept(
    read,
    refreshOn,
    paced,
    { complete, unanswered: () => true },
    {
      keepOutdated,
      key: (get) =>
        `live ${isReader(remember) ? remember(get) : (remember ?? "")}`,
      outdatedBy,
      remember: remember !== undefined,
      unavailable,
    }
  );

/** How `query` reads, and whether its last answer is kept for the person's next visit. */
export interface QueryOptions<E>
  extends CallOptions, PaceOptions, LastAnswerOptions<E> {
  /**
   * Whether the last answer is kept in the tab's memory for the next visit. Yes, unless the
   * contract says `observable: false`, or the input is read from other atoms, which may hold what
   * the person typed: `true` keeps those too, where neither holds a secret. A `returnsCredential`
   * answer is never kept, whatever this says.
   */
  readonly remember?: boolean;
}

/**
 * A function's output as an atom: `AsyncResult` of its output or its typed failures. It reads
 * again as `live` does when one of `refreshOn` runs (without `refreshOn`, when the person comes back
 * to the tab); while it does, the last output stays shown (`waiting`). `input` may read other atoms
 * (`(get) => ({ name: get(name) })`): it reads again when they change, with the same watcher.
 * `options` are `call`'s, such as `timeout` (the console's default without it), and `paced`. A
 * failure the contract types is the function's answer, and is read again by itself only when
 * `unavailable` names it, or after a reconnect, when it may mean "not up yet". On a page inside `ConsolePage` its last answer is kept in
 * the tab's memory (`remember`): the next visit shows it at once, `waiting` and dated when it was
 * read, until the fresh one is there. Define queries once, at module level or in an `Atom.family`,
 * not while rendering.
 */
export const query = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I | Reader<I>,
  refreshOn: readonly Source[] = [],
  {
    keepOutdated = true,
    outdatedBy = [],
    paced = true,
    remember = contract.observable !== false && !isReader(input),
    unavailable,
    ...options
  }: QueryOptions<E> = {}
): Atom.Atom<AsyncResult.AsyncResult<O, E | CallFailed>> => {
  // With nothing to observe, the person's return is all there is to read again on.
  const sources = refreshOn.length === 0 ? [tabReturn] : refreshOn;
  const inputOf = (get: Atom.AtomContext) =>
    isReader(input) ? input(get) : input;
  return kept(
    (get) => call(contract, inputOf(get), options),
    sources,
    paced,
    {
      complete: () => true,
      unanswered: (cause) =>
        Option.match(Cause.findErrorOption(cause), {
          onNone: () => true,
          onSome: (failure) =>
            failure instanceof CallFailed || unavailable?.(failure) === true,
        }),
    },
    {
      keepOutdated,
      key: (get) =>
        `query ${contract.id} ${options.namespace ?? ""} ${JSON.stringify(inputOf(get))}`,
      outdatedBy,
      remember: remember && contract.returnsCredential === undefined,
      unavailable,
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
