/* oxlint-disable max-classes-per-file -- a declared failure, an undeclared one and a tagged class to echo, one line each. */
// The functions the across-call proof serves and calls through the engine: one that holds, one
// that fails as asked, one that reports what it sees of its caller, one that echoes Schema types,
// and a pair joined by an observer.
import {
  Cause,
  Data,
  Deferred,
  Effect,
  Exit,
  References,
  Schema,
} from "effect";

import {
  CallFailed,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
} from "../src/index.ts";

export const WORKER = `effx-calls-${process.pid}`;

export const hold = defineFunction({
  description: "Sleeps, then records that it finished.",
  id: `${WORKER}::hold`,
  input: Schema.Struct({ millis: Schema.Int, token: Schema.String }),
  output: Schema.Struct({ done: Schema.Boolean }),
});
export const record = new Map<string, string[]>();
const note = (token: string, what: string) =>
  Effect.sync(() => {
    record.set(token, [...(record.get(token) ?? []), what]);
  });
const holdLive = implement(hold, ({ millis, token }) =>
  Effect.gen(function* holdHandler() {
    yield* Effect.addFinalizer((exit) =>
      note(token, `finalizer ${Exit.isSuccess(exit) ? "success" : "failure"}`)
    );
    yield* note(token, "started");
    yield* Effect.sleep(millis);
    yield* note(token, "finished");
    return { done: true };
  })
);

export class Shy extends Schema.TaggedError<Shy>()("Shy", {
  why: Schema.String,
}) {}
class Undeclared extends Data.TaggedError("Undeclared")<{
  readonly message: string;
}> {}
export const failing = defineFunction({
  description: "Fails in the way asked.",
  error: Shy,
  id: `${WORKER}::fail`,
  input: Schema.Struct({ kind: Schema.String }),
  output: Schema.Struct({}),
});
const failingLive = implement(failing, ({ kind }) => {
  switch (kind) {
    case "declared": {
      return Effect.fail(new Shy({ why: "declared" }));
    }
    case "defect": {
      return Effect.die(new TypeError("kaput"));
    }
    case "interrupt": {
      return Effect.interrupt;
    }
    case "two": {
      return Effect.failCause(
        Cause.combine(
          Cause.fail(new Shy({ why: "first" })),
          Cause.die(new Undeclared({ message: "second" }))
        )
      );
    }
    default: {
      return Effect.succeed({});
    }
  }
});

export const seen = defineFunction({
  description: "Says what of the caller it sees; takes a secret.",
  id: `${WORKER}::seen`,
  input: Schema.Struct({ pin: Schema.Redacted(Schema.String) }),
  output: Schema.Struct({
    logAnnotations: Schema.Array(Schema.String),
    spanId: Schema.String,
    traceId: Schema.String,
  }),
});
const seenLive = implement(seen, ({ pin }) =>
  Effect.gen(function* seenHandler() {
    const log = yield* EvlogLogger;
    log.set({ pin });
    yield* Effect.log("the pin is", pin);
    yield* Effect.annotateCurrentSpan("effx.pin", pin);
    const annotations = yield* References.CurrentLogAnnotations;
    const span = yield* Effect.orDie(Effect.currentSpan);
    return {
      logAnnotations: Object.keys(annotations),
      spanId: span.spanId,
      traceId: span.traceId,
    };
  })
);

export class Badge extends Schema.TaggedClass<Badge>()("Badge", {
  level: Schema.Int,
}) {}
export const Types = Schema.Struct({
  badge: Badge,
  big: Schema.BigInt,
  bytes: Schema.Uint8Array,
  maybe: Schema.Option(Schema.String),
  when: Schema.DateTimeZoned,
});
export const echo = defineFunction({
  description: "Echoes the types people put in contracts.",
  id: `${WORKER}::echo`,
  input: Types,
  output: Types,
});
const echoLive = implement(echo, (input) => Effect.succeed(input));

export const ping = defineFunction({
  description: "Observed.",
  id: `${WORKER}::ping`,
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});
export const pinged = defineFunction({
  description: "Runs when ping runs.",
  id: `${WORKER}::pinged`,
  input: Schema.Unknown,
  output: Schema.Struct({}),
  internal: true,
});
export const observed = Deferred.makeUnsafe<undefined>();
const pingLive = implement(ping, () => Effect.succeed({}));
const pingedLive = implement(pinged, () =>
  Effect.as(Deferred.succeed(observed, undefined), {})
);

/** Every function above, served on the proof's worker. */
export const served = serve(
  holdLive,
  failingLive,
  seenLive,
  echoLive,
  pingLive,
  pingedLive
);

export const describe = (error: unknown) => {
  if (error instanceof CallFailed) {
    return `CallFailed{${error.code}: ${error.message}}`;
  }
  return error instanceof Shy ? `Shy{why: ${error.why}}` : String(error);
};

export const outcomeOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return Cause.hasInterruptsOnly(exit.cause)
    ? "interrupted"
    : describe(Cause.squash(exit.cause));
};
