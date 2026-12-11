/* oxlint-disable max-classes-per-file -- a declared failure, an undeclared one and a tagged class to echo, one line each. */
// Proof on the engine in III_URL of what crosses a call and what does not: a caller giving up,
// failures, the trace, a Redacted field, Schema types, an observer, and a worker stopped mid-call.
// Every call goes through the engine (`dispatch: "remote"`). Leaves no function, observer or
// process behind.
//   pnpm --filter iii-effect live live/across-call.ts
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import path from "node:path";

import {
  Cause,
  Data,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  References,
  Schedule,
  Schema,
} from "effect";

import { jsonFormat } from "../src/contract.ts";
import {
  CallFailed,
  call,
  defineFunction,
  EvlogLogger,
  implement,
  layer,
  observe,
  serve,
} from "../src/index.ts";
import { slowOf } from "./across-call-stopping.ts";

const WORKER = `effx-calls-${process.pid}`;
const PLAIN = `plain-${process.pid}-secret`;
const remote = { dispatch: "remote" } as const;

let failures = 0;
const check = (label: string, ok: boolean, seen?: unknown) => {
  console.log(
    `${ok ? "ok    " : "FAILED"} ${label}${ok || seen === undefined ? "" : ` (saw ${JSON.stringify(seen)})`}`
  );
  if (!ok) {
    failures += 1;
  }
};

// --- the engine's own functions -------------------------------------------------------------
const engineFn = <I>(id: string, input: Schema.Codec<I, I>) =>
  defineFunction({ description: id, id, input, output: Schema.Unknown });
const ByTrace = Schema.Struct({ trace_id: Schema.String });
const tracesTree = engineFn("engine::traces::tree", ByTrace);
const logsList = engineFn("engine::logs::list", ByTrace);
const functionsInfo = engineFn(
  "engine::functions::info",
  Schema.Struct({ function_id: Schema.String })
);
const observersList = engineFn(
  "engine::observers::list",
  Schema.Struct({ worker: Schema.String })
);

/** Run `effect` until `done` holds for its result, every 250 ms for at most 20 s. */
const poll = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  done: (a: A) => boolean
) =>
  effect.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("250 millis"),
      times: 80,
      until: done,
    })
  );

interface SpanNode {
  readonly name: string;
  readonly span_id: string;
  readonly parent_span_id?: string;
  readonly service_name?: string;
  readonly children?: readonly SpanNode[];
}
const isNode = (value: unknown): value is SpanNode =>
  typeof value === "object" && value !== null && "span_id" in value;
const spansOf = (tree: unknown): SpanNode[] => {
  const roots =
    typeof tree === "object" && tree !== null && "roots" in tree
      ? tree.roots
      : [];
  const out: SpanNode[] = [];
  const walk = (node: unknown) => {
    if (!isNode(node)) {
      return;
    }
    out.push(node);
    for (const child of node.children ?? []) {
      walk(child);
    }
  };
  for (const root of Array.isArray(roots) ? roots : []) {
    walk(root);
  }
  return out;
};

/** JSON with every object's keys sorted: the engine stores a schema with its keys reordered. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, child: unknown) =>
    typeof child === "object" && child !== null && !Array.isArray(child)
      ? Object.fromEntries(
          Object.entries(child).toSorted(([a], [b]) => a.localeCompare(b))
        )
      : child
  );

// --- this worker's functions ----------------------------------------------------------------
const hold = defineFunction({
  description: "Sleeps, then records that it finished.",
  id: `${WORKER}::hold`,
  input: Schema.Struct({ millis: Schema.Int, token: Schema.String }),
  output: Schema.Struct({ done: Schema.Boolean }),
});
const record = new Map<string, string[]>();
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

class Shy extends Schema.TaggedError<Shy>()("Shy", { why: Schema.String }) {}
class Undeclared extends Data.TaggedError("Undeclared")<{
  readonly message: string;
}> {}
const failing = defineFunction({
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

const seen = defineFunction({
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

class Badge extends Schema.TaggedClass<Badge>()("Badge", {
  level: Schema.Int,
}) {}
const Types = Schema.Struct({
  badge: Badge,
  big: Schema.BigInt,
  bytes: Schema.Uint8Array,
  maybe: Schema.Option(Schema.String),
  when: Schema.DateTimeZoned,
});
const echo = defineFunction({
  description: "Echoes the types people put in contracts.",
  id: `${WORKER}::echo`,
  input: Types,
  output: Types,
});
const echoLive = implement(echo, (input) => Effect.succeed(input));

const ping = defineFunction({
  description: "Observed.",
  id: `${WORKER}::ping`,
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});
const pinged = defineFunction({
  description: "Runs when ping runs.",
  id: `${WORKER}::pinged`,
  input: Schema.Unknown,
  output: Schema.Struct({}),
  internal: true,
});
const observed = Deferred.makeUnsafe<undefined>();
const pingLive = implement(ping, () => Effect.succeed({}));
const pingedLive = implement(pinged, () =>
  Effect.as(Deferred.succeed(observed, undefined), {})
);

const describe = (error: unknown) => {
  if (error instanceof CallFailed) {
    return `CallFailed{${error.code}: ${error.message}}`;
  }
  return error instanceof Shy ? `Shy{why: ${error.why}}` : String(error);
};

const outcomeOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return Cause.hasInterruptsOnly(exit.cause)
    ? "interrupted"
    : describe(Cause.squash(exit.cause));
};

/** Call `hold` and give up on it in the way named. */
const giveUp = (how: string, token: string) => {
  const holding = call(hold, { millis: 1500, token }, remote);
  if (how === "Effect.timeout") {
    return Effect.exit(holding.pipe(Effect.timeout("300 millis")));
  }
  if (how === "call timeout") {
    return Effect.exit(
      call(hold, { millis: 1500, token }, { ...remote, timeout: "300 millis" })
    );
  }
  return Effect.gen(function* interruptCaller() {
    const fiber = yield* Effect.forkChild(holding);
    yield* poll(
      Effect.sync(() => record.get(token) ?? []),
      (seenSoFar) => seenSoFar.includes("started")
    );
    yield* Fiber.interrupt(fiber);
    return yield* Fiber.await(fiber);
  });
};

/** Whether a call of `fail` with `kind` failed as it should. */
const failedAsExpected = (kind: string, error: unknown) => {
  switch (kind) {
    case "declared": {
      return error instanceof Shy && error.why === "declared";
    }
    case "defect": {
      return (
        error instanceof CallFailed &&
        error.code === "invocation_failed" &&
        error.message === "kaput"
      );
    }
    case "interrupt": {
      return error instanceof CallFailed && error.code === "interrupted";
    }
    default: {
      return error instanceof Shy && error.why === "first";
    }
  }
};

// --- the checks ---------------------------------------------------------------------------
const givingUp = Effect.gen(function* givingUp() {
  console.log("\n1. A caller that gives up: the callee runs to its end.");
  for (const how of ["Effect.timeout", "Fiber.interrupt", "call timeout"]) {
    const token = `${how}-${process.pid}`;
    const exit = yield* giveUp(how, token);
    const atGiveUp = [...(record.get(token) ?? [])];
    const after = yield* poll(
      Effect.sync(() => record.get(token) ?? []),
      (seenSoFar) => seenSoFar.includes("finalizer success")
    );
    const callerSaw = outcomeOf(exit);
    console.log(`  ${how}: caller ${callerSaw}; callee ${after.join(", ")}`);
    check(
      `${how}: the caller has its exit before the callee finished`,
      !atGiveUp.includes("finished") && Exit.isFailure(exit),
      atGiveUp
    );
    check(
      `${how}: the callee finished and its finalizer saw success`,
      after.includes("finished") && after.includes("finalizer success"),
      after
    );
  }
});

const failuresOverTheWire = Effect.gen(function* failuresOverTheWire() {
  console.log("\n2. Failures over the wire.");
  for (const kind of ["declared", "defect", "interrupt", "two"]) {
    const exit = yield* Effect.exit(call(failing, { kind }, remote));
    const reasons = Exit.isFailure(exit) ? exit.cause.reasons : [];
    const [first] = reasons;
    const error =
      first !== undefined && Cause.isFailReason(first)
        ? first.error
        : undefined;
    const shown = describe(error);
    console.log(`  ${kind}: ${reasons.length} reason(s), ${shown}`);
    check(
      `${kind}: one reason, a failure, as expected`,
      reasons.length === 1 && failedAsExpected(kind, error),
      shown
    );
  }
  const missing = yield* Effect.exit(
    call(
      defineFunction({
        description: "Nobody serves it.",
        id: `${WORKER}::missing`,
        input: Schema.Struct({}),
        output: Schema.Struct({}),
      }),
      {},
      remote
    )
  );
  const missingError = Exit.isFailure(missing)
    ? Cause.squash(missing.cause)
    : undefined;
  check(
    "a function nobody serves: CallFailed function_not_found",
    missingError instanceof CallFailed &&
      missingError.code === "function_not_found",
    String(missingError)
  );
});

const traceAndSecret = Effect.gen(function* traceAndSecret() {
  console.log("\n3. The trace, annotations and a Redacted field.");
  const caller = yield* Effect.gen(function* inCallerSpan() {
    const span = yield* Effect.orDie(Effect.currentSpan);
    const answer = yield* call(
      seen,
      { pin: Redacted.make(PLAIN) },
      { ...remote, metadata: { note: "beside the payload" } }
    ).pipe(Effect.annotateLogs({ fromCaller: "log" }));
    return { answer, span };
  }).pipe(
    Effect.withSpan("effx caller"),
    Effect.annotateSpans({ fromCaller: "span" })
  );
  const { answer, span } = caller;
  check(
    "the callee's span is in the caller's trace",
    answer.traceId === span.traceId,
    answer.traceId
  );
  check(
    "the caller's log annotations do not reach the callee",
    !answer.logAnnotations.includes("fromCaller"),
    answer.logAnnotations
  );
  const tree = yield* poll(call(tracesTree, { trace_id: span.traceId }), (t) =>
    spansOf(t).some(({ span_id }) => span_id === answer.spanId)
  );
  const spans = spansOf(tree);
  const byId = new Map(spans.map((node) => [node.span_id, node]));
  const chain: string[] = [];
  let at = byId.get(answer.spanId);
  while (at !== undefined) {
    chain.push(`${at.name} [${at.service_name ?? "?"}]`);
    at =
      at.parent_span_id === undefined ? undefined : byId.get(at.parent_span_id);
  }
  console.log(`  callee span up to the root: ${chain.join(" <- ")}`);
  check(
    "the callee's span descends from the caller's call span",
    chain.some((name) => name.startsWith(`call ${seen.id} [${WORKER}]`)) &&
      chain.some((name) => name.startsWith("effx caller")),
    chain
  );
  const callerSpan = spans.find(({ name }) => name === "effx caller");
  const calleeSpan = byId.get(answer.spanId);
  const treeText = JSON.stringify(tree);
  check(
    "the caller's span annotation is on the caller's span, not the callee's",
    JSON.stringify(callerSpan).includes("fromCaller") &&
      !JSON.stringify(calleeSpan).includes("fromCaller")
  );
  const leaks = spans
    .filter((node) => JSON.stringify({ ...node, children: [] }).includes(PLAIN))
    .map(({ name, service_name }) => `${name} [${service_name ?? "?"}]`);
  console.log(
    `  spans holding the plaintext of the Redacted field: ${leaks.join(", ") || "none"}`
  );
  check(
    "the Effect span annotation of a Redacted reads <redacted>",
    JSON.stringify(calleeSpan).includes("<redacted>")
  );
  check(
    "the plaintext of a Redacted field named pin is in the engine's trace store (the SDK's payload event)",
    treeText.includes(PLAIN) &&
      leaks.some((name) => name.startsWith("execute")),
    leaks
  );
  const logs = yield* poll(call(logsList, { trace_id: span.traceId }), (l) =>
    JSON.stringify(l).includes(seen.id)
  );
  const logText = JSON.stringify(logs);
  check(
    "the callee's wide event is stored, without the plaintext and without fromCaller",
    logText.includes(seen.id) &&
      !logText.includes(PLAIN) &&
      !logText.includes("fromCaller")
  );
});

const schemaTypes = Effect.gen(function* schemaTypes() {
  console.log("\n4. Schema types through the engine.");
  const sent = {
    badge: new Badge({ level: 2 }),
    big: 12_345_678_901_234_567_890n,
    bytes: new Uint8Array([1, 2, 255]),
    maybe: Option.some("x"),
    when: DateTime.makeZonedUnsafe(new Date("2026-01-02T03:04:05.006Z"), {
      timeZone: "Asia/Tokyo",
    }),
  };
  const back = yield* call(echo, sent, remote);
  check(
    "DateTimeZoned, BigInt, Option, TaggedClass and Uint8Array come back as sent",
    DateTime.formatIsoZoned(back.when) === DateTime.formatIsoZoned(sent.when) &&
      back.big === sent.big &&
      Option.getOrUndefined(back.maybe) === "x" &&
      back.badge instanceof Badge &&
      back.badge.level === 2 &&
      back.bytes.join(",") === "1,2,255"
  );
  const info = yield* call(functionsInfo, { function_id: echo.id });
  const stored =
    typeof info === "object" && info !== null && "request_schema" in info
      ? info.request_schema
      : undefined;
  check(
    "the engine stores request_format as registered",
    canonical(stored) === canonical(jsonFormat(Types)),
    stored
  );
});

const observing = Effect.gen(function* observing() {
  console.log("\n5. observe(source, target).");
  const id = `${WORKER}-observer`;
  yield* Effect.scoped(
    Effect.gen(function* withObserver() {
      yield* observe(ping, pinged, { id });
      yield* call(ping, {}, remote);
      yield* Deferred.await(observed).pipe(Effect.timeout("10 seconds"));
      check("the target ran when the source ran", true);
      const listed = yield* call(observersList, { worker: WORKER });
      check(
        "engine::observers::list shows the observer by its id",
        JSON.stringify(listed).includes(id),
        listed
      );
    })
  );
  const after = yield* poll(
    call(observersList, { worker: WORKER }),
    (listed) => !JSON.stringify(listed).includes(id)
  );
  check(
    "closing the scope removed the observer",
    !JSON.stringify(after).includes(id)
  );
});

/** Start the stopping worker, call it, signal it mid-call, and return what the caller got. */
const stopMidCall = (mode: "finish" | "cut" | "kill") =>
  Effect.gen(function* stopWorkerMidCall() {
    const name = `${WORKER}-stop-${mode}`;
    const slow = slowOf(name);
    const lines: string[] = [];
    const child = yield* Effect.acquireRelease(
      Effect.sync(() =>
        spawn(
          process.execPath,
          [
            path.join(import.meta.dirname, "across-call-stopping.ts"),
            name,
            mode === "finish" ? "5000" : "100",
          ],
          { env: { ...process.env, OTEL_ENABLED: "false" }, stdio: "pipe" }
        )
      ),
      (spawned: ChildProcess) =>
        Effect.sync(() => {
          if (spawned.exitCode === null && spawned.signalCode === null) {
            spawned.kill("SIGKILL");
          }
        })
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      lines.push(
        ...chunk
          .toString()
          .split("\n")
          .filter((line) => line !== "")
      );
    });
    const exited = Effect.callback<number | string | null>((resume) => {
      // A process killed by a signal has no exit code, only its signal.
      if (child.exitCode !== null || child.signalCode !== null) {
        resume(Effect.succeed(child.exitCode ?? child.signalCode));
        return;
      }
      child.once("exit", (code, signal) => {
        resume(Effect.succeed(code ?? signal));
      });
    });
    yield* poll(
      Effect.exit(call(functionsInfo, { function_id: slow.id })),
      Exit.isSuccess
    );
    const caller = yield* Effect.forkChild(
      Effect.exit(
        call(slow, { millis: mode === "finish" ? 800 : 20_000 }, remote)
      )
    );
    yield* poll(
      Effect.sync(() => lines),
      (now) => now.includes("started")
    );
    child.kill(mode === "kill" ? "SIGKILL" : "SIGTERM");
    const exit = yield* Fiber.join(caller);
    const code = yield* exited;
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    console.log(
      `  ${mode}: caller ${outcomeOf(exit)}; worker printed ${lines.filter((line) => line === "started" || line.startsWith("finalizer")).join(", ")}; exit ${String(code)}`
    );
    return { code, error, exit, lines };
  }).pipe(Effect.scoped);

const stopping = Effect.gen(function* stopping() {
  console.log("\n6. A worker stopped mid-call under runMain.");
  const finish = yield* stopMidCall("finish");
  check(
    "SIGTERM within the grace: the caller gets the result, the finalizer saw success, exit 0",
    Exit.isSuccess(finish.exit) &&
      finish.lines.includes("finalizer success") &&
      finish.code === 0
  );
  const cut = yield* stopMidCall("cut");
  check(
    "SIGTERM past the grace: CallFailed interrupted, the finalizer saw an interruption, exit 0",
    cut.error instanceof CallFailed &&
      cut.error.code === "interrupted" &&
      cut.lines.includes("finalizer interrupted") &&
      cut.code === 0
  );
  const kill = yield* stopMidCall("kill");
  check(
    "SIGKILL: the caller gets CallFailed invocation_stopped from the engine",
    kill.error instanceof CallFailed &&
      kill.error.code === "invocation_stopped",
    describe(kill.error)
  );
});

const program = Effect.gen(function* program() {
  yield* poll(
    Effect.exit(call(functionsInfo, { function_id: seen.id })),
    Exit.isSuccess
  );
  yield* givingUp;
  yield* failuresOverTheWire;
  yield* traceAndSecret;
  yield* schemaTypes;
  yield* observing;
  yield* stopping;
});

const worker = layer({
  description: "Proves what crosses a call, on an engine.",
  name: WORKER,
  version: "0.0.0-live",
});

const exit = await Effect.runPromiseExit(
  program.pipe(
    Effect.provide(
      serve(
        holdLive,
        failingLive,
        seenLive,
        echoLive,
        pingLive,
        pingedLive
      ).pipe(Layer.provideMerge(worker))
    )
  )
);
if (exit._tag === "Failure") {
  console.error(Cause.pretty(exit.cause));
  failures += 1;
}
console.log(
  failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`
);
process.exit(failures === 0 ? 0 : 1);
