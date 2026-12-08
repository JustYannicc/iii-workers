// A flow's worker without an engine: iii-effect's test layer over one in-memory state, with
// stand-ins for what reaches the person and for outside functions that write a ledger. Closing a process is a
// crash (its fibers stop, its leases stay); booting another over the same state is a restart.
import { Effect, Exit, Layer, Option, Schema, Scope } from "effect";
import {
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type {
  CallFailed,
  IIIWorker,
  MemoryState,
  TestLayerOptions,
} from "iii-effect";

export { call } from "iii-effect";

export const WORKER = "test-flow";

const asRecord = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown)
);
const asKeys = Schema.decodeUnknownOption(
  Schema.Struct({ keys: Schema.Array(Schema.String) })
);
const asMembers = Schema.decodeUnknownSync(
  Schema.Struct({ members: Schema.Array(Schema.String) })
);
const asSlot = Schema.decodeUnknownOption(
  Schema.Struct({ key: Schema.String, scope: Schema.String })
);

/** The members a set's report named. */
export const reportedMembers = (ledger: Ledger, n = 0) => [
  ...asMembers(effectsOf(ledger, "report")[n]?.payload).members,
];
/** The slot a state call is about, if it names one. */
export const slotOf = (payload: unknown) =>
  Option.getOrUndefined(asSlot(payload));

/** What the stand-ins were asked to do, in order. */
export interface Ledger {
  readonly raised: { key: string; title: string; body?: string | undefined }[];
  /** Outside effects: one entry per call, `repeat` when its key was seen before. */
  readonly effects: {
    fn: string;
    key: string;
    repeat: boolean;
    payload: unknown;
  }[];
}
export const newLedger = (): Ledger => ({ effects: [], raised: [] });
export const effectsOf = (ledger: Ledger, fn: string) =>
  ledger.effects.filter((entry) => entry.fn === fn && !entry.repeat);

export const send = defineFunction({
  description: "Stand-in: sends something outside, once per key.",
  id: "out::send",
  input: Schema.Struct({ key: Schema.String, to: Schema.String }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});
export const notify = defineFunction({
  description: "Stand-in: tells the person something.",
  id: "out::notify",
  input: Schema.Struct({ key: Schema.String, text: Schema.String }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});
export const report = defineFunction({
  description: "Stand-in: reports a set.",
  id: "out::report",
  input: Schema.Struct({
    key: Schema.String,
    members: Schema.Array(Schema.String),
  }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});
/** Stand-in for whatever reaches the person (a chat bridge, mail): one question per key. */
export const ask = defineFunction({
  description: "Stand-in: puts a question to the person, one per key.",
  id: "person::ask",
  input: Schema.Struct({
    answerWith: Schema.String,
    body: Schema.optionalKey(Schema.String),
    key: Schema.String,
    options: Schema.Array(Schema.String),
    title: Schema.String,
  }),
  output: Schema.Struct({ item: Schema.String }),
});

/** Hooks a test sets to make an outside call slow or failing, or to crash in the middle of it. */
export interface Hooks {
  before?: (fn: string, payload: unknown) => Effect.Effect<void, CallFailed>;
  /** After the effect is in the ledger, before the caller hears back: where a crash loses the answer. */
  after?: (fn: string, payload: unknown) => Effect.Effect<void>;
}

export const standIns = (ledger: Ledger, hooks: Hooks) => {
  const effect = (fn: string) => (payload: { key: string }) =>
    Effect.gen(function* recordEffect() {
      yield* (hooks.before?.(fn, payload) ?? Effect.void).pipe(Effect.orDie);
      const repeat = ledger.effects.some(
        (entry) => entry.fn === fn && entry.key === payload.key
      );
      ledger.effects.push({ fn, key: payload.key, payload, repeat });
      yield* hooks.after?.(fn, payload) ?? Effect.void;
      return { ok: true };
    });
  return serve(
    implement(ask, (input) =>
      Effect.sync(() => {
        if (!ledger.raised.some((item) => item.key === input.key)) {
          ledger.raised.push({
            body: input.body,
            key: input.key,
            title: input.title,
          });
        }
        return { item: input.key };
      })
    ),
    implement(send, effect("send")),
    implement(notify, effect("notify")),
    implement(report, effect("report"))
  );
};

export interface Process<O = never> {
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, O | IIIWorker>
  ) => Promise<A>;
  readonly close: () => Promise<void>;
}

/** Start a "process": `flow` (its layer with what it needs provided) on a test worker over `state`. */
export const boot = async <O>(
  flow: Layer.Layer<O, unknown, IIIWorker>,
  options: {
    readonly state: MemoryState;
    readonly ledger: Ledger;
    readonly hooks?: Hooks;
    readonly intercept?: TestLayerOptions["intercept"];
    /** Emits when the test says the connection to the engine came back. */
    readonly reconnects?: TestLayerOptions["reconnects"];
  }
): Promise<Process<O>> => {
  const worker = standIns(options.ledger, options.hooks ?? {}).pipe(
    Layer.provideMerge(
      testLayer({
        name: WORKER,
        state: options.state,
        ...(options.intercept === undefined
          ? {}
          : { intercept: options.intercept }),
        ...(options.reconnects === undefined
          ? {}
          : { reconnects: options.reconnects }),
      })
    )
  );
  const app = flow.pipe(Layer.provideMerge(worker));
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(app, scope));
  return {
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    },
    run: async (effect) =>
      await Effect.runPromise(effect.pipe(Effect.provideContext(context))),
  };
};

/** Until `check` holds, checked every millisecond; fails after 30 s showing `seen`. */
export const until = async (
  what: string,
  check: () => boolean,
  seen?: () => unknown
) => {
  await Effect.runPromise(
    waitFor(what, check, seen === undefined ? {} : { seen })
  );
};

/** Until the Effect `check`, run in `process`, answers true; fails after 30 s. */
export const untilEffect = async <O>(
  process: Process<O>,
  what: string,
  check: Effect.Effect<boolean, unknown, O | IIIWorker>
) => {
  const deadline = Date.now() + 30_000;
  const waiting = Effect.gen(function* untilItHolds() {
    while (!(yield* check.pipe(Effect.orElseSucceed(() => false)))) {
      if (Date.now() > deadline) {
        return yield* Effect.die(new Error(`waited 30 seconds for ${what}`));
      }
      yield* Effect.sleep("5 millis");
    }
    return true;
  });
  await process.run(waiting);
};

/** A record as stored, straight from the in-memory state worker. */
export const stored = (state: MemoryState, scope: string, key: string) => {
  const value = state("state::get", { key, scope })?.value;
  return Option.getOrUndefined(asRecord(value));
};

/** Write a value straight into the in-memory state worker, as another process or an old version would. */
export const write = (
  state: MemoryState,
  scope: string,
  key: string,
  value: unknown
) => {
  state("state::set", { key, scope, value });
};

export const keysIn = (state: MemoryState, scope: string): string[] => {
  const value = asKeys(state("state::list_keys", { scope })?.value);
  return Option.match(value, {
    onNone: () => [],
    onSome: ({ keys }) => [...keys],
  });
};
