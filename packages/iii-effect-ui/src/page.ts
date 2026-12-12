// A page's state as Effect atoms. `consoleRuntime` runs Effects against the console tab's engine
// client; `query` reads a function and reads it again whenever a function it names runs (in this
// tab or anywhere else), as iii's useWorkerLive does; `action` calls a function when asked.
import type { ExtensionIii } from "@iii-dev/console-ui";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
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

/** What a query re-reads on: a function, by its contract or id, or a full observer source. */
export type Source = { readonly id: string } | string | ObserveSource;

const sourceOf = (source: Source): ObserveSource => {
  if (typeof source === "string") {
    return { function_id: source };
  }
  return "function_id" in source ? source : { function_id: source.id };
};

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

/**
 * Re-read when the person comes back to the tab: the fallback when observing is refused. Outside
 * a browser (a test) there is no tab, and nothing happens.
 */
const onReturn = (changed: () => void) =>
  Effect.gen(function* listenForReturn() {
    const win: unknown = Reflect.get(globalThis, "window");
    const doc: unknown = Reflect.get(globalThis, "document");
    if (!(listenable(win) && listenable(doc))) {
      return;
    }
    // The fiber's clock, read in the browser's listeners: tests move it with TestClock.
    const clock = yield* Clock.Clock;
    // Coming back to the tab fires both events; one read is enough.
    let last = Number.NEGATIVE_INFINITY;
    const visible = () => {
      const now = clock.currentTimeMillisUnsafe();
      if (doc.hidden !== true && now - last > RETURN_WINDOW_MS) {
        last = now;
        changed();
      }
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        win.addEventListener("focus", visible);
        doc.addEventListener("visibilitychange", visible);
        return () => {
          win.removeEventListener("focus", visible);
          doc.removeEventListener("visibilitychange", visible);
        };
      }),
      (remove) => Effect.sync(remove)
    );
  });

/**
 * 16 random bytes as hex. Not `crypto.randomUUID`: browsers offer it only on secure pages, and
 * iii's console is often reached over plain http on a private network.
 */
const randomId = () => Hex.encode(crypto.getRandomValues(new Uint8Array(16)));

/**
 * Counts the calls of `sources` while it runs. With no sources, or when the console refuses to
 * observe them, it counts the times the person comes back to the tab instead, as iii's
 * useWorkerLive does; with no sources it registers nothing with the engine.
 */
export const changes = (
  sources: readonly Source[]
): Stream.Stream<number, never, IIIWorker> =>
  Stream.callback<number, never, IIIWorker>((queue) =>
    Effect.gen(function* watchChanges() {
      let count = 0;
      const changed = () => {
        count += 1;
        Queue.offerUnsafe(queue, count);
      };
      const observed =
        sources.length > 0 && (yield* observeCalls(sources, changed));
      if (!observed) {
        yield* onReturn(changed);
      }
    })
  );

/**
 * Observe `sources` while the scope lives, handing `onCall` what each call returned (an event
 * function returns its event); whether the console agreed. `changes` and `events` are both this.
 */
export const observeCalls = (
  sources: readonly Source[],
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
    // oxlint-disable-next-line unicorn/no-array-for-each -- Effect.forEach, not an array's.
    return yield* Effect.forEach(
      sources,
      (source) => worker.observe(sourceOf(source), id, {}),
      { discard: true }
    ).pipe(
      Effect.tapError((refused) =>
        Effect.logWarning("the console refused to observe", refused)
      ),
      Effect.isSuccess
    );
  });

/** A query's input read from other atoms. */
type Reader<I> = (get: Atom.AtomContext) => I;

// A function's input is a struct, never a function, so a function here is a reader.
const isReader = <I>(input: I | Reader<I>): input is Reader<I> =>
  typeof input === "function";

/**
 * A function's output as an atom: `AsyncResult` of its output or its typed failures. It reads
 * again each time one of `refreshOn` runs (without `refreshOn`, when the person comes back to the
 * tab); while it does, the last output stays shown (`waiting`). `input` may read other atoms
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
  const changed = consoleRuntime.atom(changes(refreshOn));
  return consoleRuntime.atom((get) => {
    get(changed);
    return call(contract, isReader(input) ? input(get) : input, options);
  });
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
