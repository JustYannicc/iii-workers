// Proof, on the engine in III_URL, that a failure's words stay off every record: a marker goes
// into failures of each kind, on the side that fails and on the side that calls (awaited, retried,
// timed out, interrupted, not waited for, observed, inside a workflow step), and then every span of
// every trace and every log the engine holds is searched for it. The callers must still get the
// marker, and an answer's `trace` must lead to the record of its call. It searches whole records,
// so it fails wherever a new iii-sdk or engine writes the words. One thing is left out: the inputs
// and outputs iii's `state` worker, which is handed a workflow's result, copies onto its own spans.
// That process's III_DISABLE_TRACE_PAYLOADS turns them off.
//   pnpm engine && pnpm --filter iii-effect-workflow live live/failed-calls.ts
// CI runs it in the `registry` job, on every pull request that can reach a worker.
import "iii-effect/private";
import { Effect, Exit, Layer, Schedule, Schema } from "effect";
import { Activity, Workflow } from "effect/workflow";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  layer,
  observe,
  serve,
} from "iii-effect";
import { CallAction, registerWorker } from "iii-sdk";

import * as IIIWorkflow from "../src/index.ts";

const NAME = `failed-calls-${process.pid}`;
const MARK = `Marker${process.pid}`;
const WORDS = `the diary of ${MARK}`;
const remote = { dispatch: "remote" } as const;
const Nothing = Schema.Struct({});

let failures = 0;
const check = (what: string, ok: boolean, seen?: Schema.Json) => {
  console.log(
    `${ok ? "ok    " : "FAILED"} ${what}${ok || seen === undefined ? "" : ` (saw ${JSON.stringify(seen)})`}`
  );
  if (!ok) {
    failures += 1;
  }
};

class NoteNotFound extends Schema.TaggedError<NoteNotFound>()("NoteNotFound", {
  path: Schema.String,
}) {
  override get message() {
    return `No note ${this.path}`;
  }
}

const Way = Schema.Literals([
  "typed",
  "code",
  "error",
  "class",
  "string",
  "slow",
]);
const fail = defineFunction({
  description: "Fails the way it is asked to, with the marker in it.",
  error: Schema.Union([NoteNotFound, CallFailed]),
  id: `${NAME}::fail`,
  input: Schema.Struct({ path: Schema.String, way: Way }),
  output: Nothing,
});
const defects = {
  class: (path: string) =>
    Object.assign(new Error(path), { _tag: MARK, name: MARK }),
  error: (path: string) => new TypeError(path, { cause: new Error(path) }),
  string: (path: string) => path,
};
const failLive = implement(fail, ({ path, way }) =>
  Effect.gen(function* failing() {
    if (way === "typed") {
      return yield* new NoteNotFound({ path });
    }
    if (way === "code") {
      return yield* new CallFailed({
        code: MARK,
        functionId: "a::b",
        message: path,
      });
    }
    if (way === "slow") {
      // Longer than its callers wait: it fails when nobody is left to hear it.
      yield* Effect.sleep("1 second");
      return yield* new NoteNotFound({ path });
    }
    return yield* Effect.die(defects[way](path));
  })
);

const ask = (way: typeof Way.Type) => call(fail, { path: WORDS, way }, remote);

const Step = Workflow.make("Step", {
  error: Schema.Union([NoteNotFound, CallFailed]),
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Nothing,
});
const StepLive = Step.toLayer(() =>
  Activity.make({
    error: Schema.Union([NoteNotFound, CallFailed]),
    execute: ask("typed"),
    name: "asks",
    success: Nothing,
  })
);

// Calls from inside a function, as one of our workers calls another.
const relay = defineFunction({
  description: "Calls the failing function every way a caller can.",
  id: `${NAME}::relay`,
  input: Nothing,
  output: Schema.Struct({ saw: Schema.Array(Schema.String) }),
});
const sawOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? "nothing failed"
    : JSON.stringify(
        exit.cause.reasons.map((reason) =>
          reason._tag === "Fail" ? reason.error : reason._tag
        )
      );
const relayLive = implement(relay, () =>
  Effect.gen(function* everyWay() {
    const awaited = yield* Effect.exit(ask("typed"));
    const retried = yield* Effect.exit(
      ask("typed").pipe(
        Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 2 })
      )
    );
    const timedOut = yield* Effect.exit(
      call(
        fail,
        { path: WORDS, way: "slow" },
        { ...remote, timeout: "300 millis" }
      )
    );
    yield* ask("slow").pipe(Effect.timeoutOption("300 millis"), Effect.exit);
    return { saw: [awaited, retried, timedOut].map(sawOf) };
  })
);

const onDone = defineFunction({
  description: "An event the failing function observes.",
  id: `${NAME}::on-done`,
  input: Schema.Struct({ path: Schema.String, way: Way }),
  output: Nothing,
  private: true,
});

const engineFn = <I>(id: string, input: Schema.Codec<I, I>) =>
  defineFunction({ description: id, id, input, output: Schema.Json });
const spansList = engineFn(
  "engine::traces::spans",
  Schema.Struct({
    include_internal: Schema.Boolean,
    limit: Schema.Int,
    offset: Schema.Int,
    search_all_spans: Schema.Boolean,
  })
);
const logsOf = engineFn(
  "engine::logs::list",
  Schema.Struct({ limit: Schema.Int })
);
const Span = Schema.StructWithRest(
  Schema.Struct({
    events: Schema.Array(Schema.Json),
    name: Schema.String,
    service_name: Schema.String,
    trace_id: Schema.String,
  }),
  [Schema.Record(Schema.String, Schema.Json)]
);
const decodeSpans = Schema.decodeUnknownSync(
  Schema.Struct({ spans: Schema.Array(Span) })
);
const isPayloadEvent = Schema.is(
  Schema.Struct({
    name: Schema.Literals(["iii.invocation.input", "iii.invocation.output"]),
  })
);

/** A span as its JSON, without the payload events of the `state` worker's. */
const textOf = (span: typeof Span.Type): string =>
  JSON.stringify(
    span.service_name === "state"
      ? { ...span, events: span.events.filter((each) => !isPayloadEvent(each)) }
      : span
  );

const decodeLogs = Schema.decodeUnknownSync(
  Schema.Struct({ logs: Schema.Array(Schema.Json), total: Schema.Int })
);

const PAGE = 1000;

/**
 * Everything the engine holds: every span, those of iii's internal functions and of traces without
 * a root included, and the logs.
 */
const records = Effect.gen(function* everything() {
  const spans: (typeof Span.Type)[] = [];
  // To the first empty page, whatever an engine makes of `limit`.
  for (let more = true; more;) {
    const page = decodeSpans(
      yield* call(spansList, {
        include_internal: true,
        limit: PAGE,
        offset: spans.length,
        search_all_spans: true,
      })
    );
    spans.push(...page.spans);
    more = page.spans.length > 0;
  }
  const logs = decodeLogs(yield* call(logsOf, { limit: PAGE }));
  return {
    logs: JSON.stringify(logs),
    logsWhole: logs.logs.length === logs.total,
    spans,
  };
});

/**
 * How often the failing function runs below: five ways, six times from the relay (one call, three
 * tries, two that are too slow), from the workflow's step, as an observer, and for the plain
 * client twice.
 */
const RUNS = 5 + 6 + 1 + 1 + 2;
const runsIn = (spans: readonly (typeof Span.Type)[]) =>
  spans.filter(({ name }) => name === `execute ${fail.id}`).length;

const program = Effect.gen(function* proof() {
  for (const way of ["typed", "code"] as const) {
    const saw = sawOf(yield* Effect.exit(ask(way)));
    check(
      `a caller of a ${way} failure gets it whole`,
      saw.includes(WORDS),
      saw
    );
  }
  for (const way of ["error", "class", "string"] as const) {
    const saw = sawOf(yield* Effect.exit(ask(way)));
    check(
      `a ${way} thrown answers without its words`,
      !saw.includes(MARK),
      saw
    );
  }
  const { saw } = yield* call(relay, {}, remote);
  check(
    "a worker's own calls get the failure whole",
    saw.slice(0, 2).every((each) => each.includes(WORDS)),
    saw
  );
  check(
    "a call that ran out of time says so",
    saw[2]?.includes("TIMEOUT") === true,
    saw[2]
  );
  const step = sawOf(yield* Effect.exit(Step.execute({ id: NAME })));
  check("a workflow step's failure is whole", step.includes(WORDS), step);
  yield* observe(onDone, fail);
  yield* call(onDone, { path: WORDS, way: "typed" }, remote);

  // A plain SDK client: what an agent or `iii call` reads, and a call nobody waits for.
  // Open until the end: its shutdown would end the telemetry this process shares with it.
  const plain = yield* Effect.acquireRelease(
    Effect.sync(() =>
      registerWorker(process.env.III_URL, {
        otel: { enabled: false },
        workerName: `${NAME}-plain`,
      })
    ),
    (client) =>
      Effect.promise(async () => {
        await client.shutdown();
      })
  );
  const payload = { path: WORDS, way: "typed" };
  const answer = yield* Effect.promise(async () => {
    await plain.call({
      action: CallAction.Void(),
      function_id: fail.id,
      payload,
    });
    try {
      return JSON.stringify(
        await plain.call({ function_id: fail.id, payload })
      );
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  const trace =
    /"trace":"(?<id>[0-9a-f]{32})"/u.exec(answer)?.groups?.id ?? "none";
  check(
    "a plain client's answer is whole and names its trace",
    answer.includes(WORDS) && trace !== "none",
    answer
  );

  // Every one of the failing function's runs has left its span, and the last one its wide event.
  const held = yield* records.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("500 millis"),
      times: 40,
      until: ({ logs, spans }) =>
        logs.includes(trace) && runsIn(spans) === RUNS,
    })
  );
  const texts = held.spans.map(textOf);
  const text = texts.filter((each) => each.includes(NAME)).join("\n");
  check(
    `the engine holds the span of each of the ${RUNS} failed calls`,
    runsIn(held.spans) === RUNS,
    runsIn(held.spans)
  );
  for (const name of [
    "NoteNotFound",
    "CallFailed",
    "invocation_failed",
    "TIMEOUT",
  ]) {
    check(`a record says ${name}`, text.includes(name));
  }
  const at = texts.filter((each) => each.includes(trace)).join("\n");
  check(
    "the trace an answer names holds the function, the worker and the failure",
    [fail.id, NAME, "NoteNotFound"].every((each) => at.includes(each))
  );
  const marked = texts.filter((each) => each.includes(MARK));
  check(
    `the marker is in none of ${texts.length} spans`,
    marked.length === 0,
    marked.map((each) =>
      each.slice(Math.max(0, each.indexOf(MARK) - 400), each.indexOf(MARK) + 40)
    )
  );
  check("every log was read", held.logsWhole);
  const inLogs = held.logs.indexOf(MARK);
  check(
    "the marker is in no log and no wide event",
    inLogs === -1,
    held.logs.slice(Math.max(0, inLogs - 400), inLogs + 40)
  );
});

const exit = await Effect.runPromiseExit(
  Effect.scoped(program).pipe(
    Effect.provide(
      Layer.mergeAll(
        StepLive,
        serve(
          failLive,
          relayLive,
          implement(onDone, () => Effect.succeed({}))
        )
      ).pipe(
        Layer.provideMerge(
          IIIWorkflow.layer({ flush: false, sweep: false, worker: NAME })
        ),
        Layer.provideMerge(
          layer({
            description: "Proves a failure's words stay off records.",
            name: NAME,
            version: "0.0.0-live",
          })
        )
      )
    ),
    Effect.timeout("60 seconds")
  )
);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures += 1;
}
process.exit(failures === 0 ? 0 : 1);
