// Proof on the engine in III_URL of what crosses a call and what does not: a caller giving up,
// failures, the trace, a Redacted field, Schema types, an observer, and a worker stopped mid-call.
// Every call goes through the engine (`dispatch: "remote"`). Leaves no function, observer or
// process behind.
//   pnpm --filter iii-effect live live/across-call.ts
import {
  Cause,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";

import {
  CallFailed,
  call,
  defineFunction,
  layer,
  observe,
} from "../src/index.ts";
import { jsonFormat } from "../src/json-format.ts";
import {
  canonical,
  check,
  failureCount,
  functionsInfo,
  logsList,
  observersList,
  poll,
  remote,
  spansOf,
  tracesTree,
} from "./across-call-engine.ts";
import {
  Badge,
  describe,
  echo,
  failing,
  hold,
  observed,
  outcomeOf,
  ping,
  pinged,
  record,
  seen,
  served,
  Shy,
  Types,
  WORKER,
} from "./across-call-functions.ts";
import { stopping } from "./across-call-stop.ts";

const PLAIN = `plain-${process.pid}-secret`;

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
  program.pipe(Effect.provide(served.pipe(Layer.provideMerge(worker))))
);
const failed = failureCount() + (exit._tag === "Failure" ? 1 : 0);
if (exit._tag === "Failure") {
  console.error(Cause.pretty(exit.cause));
}
console.log(
  failed === 0 ? "\nall checks passed" : `\n${failed} check(s) failed`
);
process.exit(failed === 0 ? 0 : 1);
