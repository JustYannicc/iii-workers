// Runs failing functions on the real SDK against the engine stand-in, and hands back what each
// caller was answered and every span the SDK exported: for the tests of what a failure leaves in a
// trace, with payloads off (failed-spans-private.test.ts) and on (failed-spans-public.test.ts).
import { Effect, Layer, Schema } from "effect";

import {
  CallFailed,
  defineFunction,
  implement,
  layer,
  serve,
} from "../src/index.ts";
import { engineStandIn } from "./engine-stand-in.ts";

/** A person's words, in every place a failure can carry them. */
export const WORDS = "Diary of a private person";

/** A person's name that reads like a failure's: a tag, a code or a class. */
export const PERSON = "Alexandra";

class NoteNotFound extends Schema.TaggedError<NoteNotFound>()("NoteNotFound", {
  path: Schema.String,
}) {
  override get message() {
    return `No note ${this.path}`;
  }
}

const Asked = Schema.Struct({
  path: Schema.String.check(
    Schema.makeFilter((path) => path !== "" || `${WORDS} is no path`)
  ),
});
const Nothing = Schema.Struct({});

const read = defineFunction({
  description: "Fails with a typed failure that holds the words.",
  // Nested, as a contract that takes a service's shared failures in as one.
  error: Schema.Union([Schema.Union([NoteNotFound, CallFailed]), Schema.Never]),
  id: "stand-in::read",
  input: Asked,
  output: Nothing,
});
const relay = defineFunction({
  description: "Passes on a call's failure that holds the words.",
  error: Schema.Union([NoteNotFound, CallFailed]),
  id: "stand-in::relay",
  input: Nothing,
  output: Nothing,
});
const crash = defineFunction({
  description: "Crashes with the words.",
  id: "stand-in::crash",
  input: Nothing,
  output: Nothing,
});

const Open = Schema.Struct({ _tag: Schema.String, path: Schema.String });
const open = defineFunction({
  description: "Fails with a tag the contract leaves open, a name in it.",
  error: Open,
  id: "stand-in::open",
  input: Nothing,
  output: Nothing,
});

const pass = defineFunction({
  description: "Passes on a call's failure whose code is a name.",
  error: CallFailed,
  id: "stand-in::pass",
  input: Nothing,
  output: Nothing,
});
const Way = Schema.Literals(["cause", "class", "library", "string", "tagged"]);
const thrown = defineFunction({
  description: "Crashes with something no contract declares.",
  id: "stand-in::thrown",
  input: Schema.Struct({ way: Way }),
  output: Nothing,
});

/** An error whose name was made while the worker ran. */
const named = (error: Error, name: string) =>
  Object.assign(error, { _tag: name, name });

const unwritten = defineFunction({
  description:
    "Succeeds with an answer its contract does not take, under the words.",
  id: "stand-in::unwritten",
  input: Nothing,
  output: Schema.Record(Schema.String, Schema.Struct({ count: Schema.Int })),
});

const defects = {
  cause: () => new Error(WORDS, { cause: new Error(WORDS) }),
  class: () => named(new Error(WORDS), PERSON),
  library: () => new TypeError(WORDS),
  string: () => WORDS,
  tagged: () => new NoteNotFound({ path: WORDS }),
} satisfies Record<typeof Way.Type, () => Error | string>;

const served = (url: string) =>
  serve(
    implement(read, ({ path }) => new NoteNotFound({ path })),
    implement(
      relay,
      () =>
        new CallFailed({
          code: "TIMEOUT",
          functionId: "other::read",
          message: WORDS,
        })
    ),
    implement(open, () => Effect.fail({ _tag: PERSON, path: WORDS })),
    implement(
      pass,
      () => new CallFailed({ code: PERSON, functionId: "a::b", message: WORDS })
    ),
    implement(thrown, ({ way }) =>
      Effect.suspend(() => Effect.die(defects[way]()))
    ),
    implement(unwritten, () => Effect.succeed({ [WORDS]: { count: 1.5 } })),
    implement(crash, () => Effect.die(new Error(WORDS)))
  ).pipe(
    Layer.provideMerge(
      layer({
        description: "The stand-in's worker.",
        name: "stand-in",
        shutdownGrace: 0,
        url,
        version: "0.0.1",
      })
    )
  );

/** Each failing call's answer as its caller gets it, the spans, and all that was exported as sent. */
export const failThroughLayer = async () => {
  const engine = await engineStandIn();
  const calls = Effect.promise(async () => ({
    crash: JSON.stringify(await engine.invoke(crash.id, {})),
    open: JSON.stringify(await engine.invoke(open.id, {})),
    pass: JSON.stringify(await engine.invoke(pass.id, {})),
    read: JSON.stringify(await engine.invoke(read.id, { path: WORDS })),
    refused: JSON.stringify(await engine.invoke(read.id, { path: "" })),
    relay: JSON.stringify(await engine.invoke(relay.id, {})),
    thrown: JSON.stringify(
      await Promise.all(
        Way.literals.map(async (way) => await engine.invoke(thrown.id, { way }))
      )
    ),
    unwritten: JSON.stringify(await engine.invoke(unwritten.id, {})),
  }));
  try {
    // Leaving the layer flushes the spans.
    const answers = await Effect.runPromise(
      Effect.scoped(Effect.andThen(Layer.build(served(engine.url)), calls))
    );
    await engine.when(() =>
      [read, relay, open, pass, crash, thrown, unwritten].every(({ id }) =>
        engine.spans.some((batch) => batch.includes(`execute ${id}`))
      )
    );
    return {
      answers,
      exported: [...engine.telemetry, JSON.stringify(engine.logs)].join("\n"),
      records: engine.logs.map(({ payload }) => payload),
      spans: engine.spans.flatMap(executeSpans),
    };
  } finally {
    await engine.close();
  }
};

const Text = Schema.Struct({ stringValue: Schema.optionalKey(Schema.String) });
const SpanSchema = Schema.Struct({
  events: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        attributes: Schema.Array(
          Schema.Struct({ key: Schema.String, value: Text })
        ),
        name: Schema.String,
      })
    )
  ),
  name: Schema.String,
  status: Schema.Struct({ message: Schema.optionalKey(Schema.String) }),
});
const decodeBatch = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      resourceSpans: Schema.Array(
        Schema.Struct({
          scopeSpans: Schema.Array(
            Schema.Struct({ spans: Schema.Array(SpanSchema) })
          ),
        })
      ),
    })
  )
);

/** What each span of a batch says of its failure. */
const executeSpans = (batch: string) =>
  decodeBatch(batch)
    .resourceSpans.flatMap(({ scopeSpans }) => scopeSpans)
    .flatMap(({ spans }) => spans)
    .map((span) => ({
      exceptions: (span.events ?? [])
        .filter((event) => event.name === "exception")
        .map((event) =>
          Object.fromEntries(
            event.attributes.map(({ key, value }) => [key, value.stringValue])
          )
        ),
      name: span.name,
      status: span.status.message,
    }));
