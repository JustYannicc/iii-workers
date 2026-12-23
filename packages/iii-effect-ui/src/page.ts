// A page's state as Effect atoms. `consoleRuntime` runs Effects against the console tab's engine
// client; `query` reads a function and reads it again whenever a function it names runs (in this
// tab or anywhere else), as iii's useWorkerLive does; `action` calls a function when asked.
import type { ExtensionIii } from "@iii-dev/console-ui";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { AtomRegistry } from "effect/reactivity/AtomRegistry";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { call, IIIWorker } from "iii-effect/client";
import type { CallOptions, ObserveSource } from "iii-effect/client";
import type { CallFailed, FunctionSpec } from "iii-effect/contract";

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

/** Whether the page's tab is behind another now: false where there is no tab (a test). */
export const tabHidden = (): boolean => browserTab()?.doc.hidden === true;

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
 * is one signal when it is shown. The engine tells an observer that is away nothing later, so a
 * reconnect is a signal too.
 */
const signals = (
  sources: readonly Source[]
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
        open = false;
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
      yield* worker.reconnects.pipe(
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

/**
 * Counts what may have changed while it runs: the calls of `sources`, told at most once a second,
 * held while the tab is hidden and told when it is shown, and the tab's connection coming back.
 * With no sources, or when the console refuses to observe one, it also counts the times the person
 * comes back to the tab, as iii's useWorkerLive does; with no sources it registers nothing with
 * the engine.
 */
export const changes = (
  sources: readonly Source[]
): Stream.Stream<number, never, IIIWorker> =>
  signals(sources).pipe(Stream.map(({ count }) => count));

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

/**
 * A read as an atom that keeps itself current: it reads again when one of `refreshOn` runs and when
 * the tab's connection comes back, as `changes` paces it. What it
 * observes outlives each read, so no change falls between two of them. A change during a read waits
 * for it and is read after: a read that is slower than the changes still ends. Refreshing it reads
 * again at once.
 */
export const live = <A, E>(
  read: (
    get: Atom.AtomContext
  ) => Effect.Effect<A, E, AtomRegistry | IIIWorker | Scope.Scope>,
  refreshOn: readonly Source[]
): Atom.Atom<AsyncResult.AsyncResult<A, E>> => {
  const changed = consoleRuntime.atom(signals(refreshOn));
  const current = consoleRuntime.atom(read);
  const keeper = Atom.make((get) => {
    let again = false;
    get.subscribe(changed, (signal) => {
      if (!AsyncResult.isSuccess(signal)) {
        return;
      }
      if (get.once(current).waiting && !signal.value.back) {
        again = true;
        return;
      }
      again = false;
      get.refresh(current);
    });
    get.subscribe(current, ({ waiting }) => {
      if (again && !waiting) {
        again = false;
        get.refresh(current);
      }
    });
  });
  return Atom.transform(current, (get) => {
    get.mount(keeper);
    return get(current);
  });
};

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
 * `options` are `call`'s, such as `timeout` (the console's default without it). Define queries
 * once, at module level or in an `Atom.family`, not while rendering.
 */
export const query = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I | Reader<I>,
  refreshOn: readonly Source[] = [],
  options: CallOptions = {}
): Atom.Atom<AsyncResult.AsyncResult<O, E | CallFailed>> => {
  // With nothing to observe, the person's return is all there is to read again on.
  const sources = refreshOn.length === 0 ? [tabReturn] : refreshOn;
  return live(
    (get) => call(contract, isReader(input) ? input(get) : input, options),
    sources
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
