// Call one function on the engine, print the result, and print the trace the call started so
// its wide events can be found.
//   pnpm call greeter::greet '{"name":"Ada"}'
import { withSpan } from "@iii-dev/helpers/observability";
import { registerWorker } from "iii-sdk";

import { exitUnlessScratch } from "./scratch-engine.ts";

const [functionId, rawPayload = "{}"] = process.argv.slice(2);
if (functionId === undefined || functionId === "") {
  console.error("usage: pnpm call <function-id> [json-payload]");
  process.exit(2);
}
// Only this worktree's scratch engine, unless III_ALLOW_SHARED_ENGINE=1.
exitUnlessScratch();

// The SDK reports its setup on stdout (console.debug, .log, .info); stdout is for the result alone.
// Its OpenTelemetry lines name the engine's address, which ends up pasted into reports: dropped.
const writeResult = console.log;
const writeNote = console.error;
const engineAddress = process.env.III_URL ?? "";
const note = (...parts: unknown[]) => {
  const line = parts.map(String).join(" ");
  if (
    line.startsWith("[OTel]") ||
    (engineAddress !== "" && line.includes(engineAddress))
  ) {
    return;
  }
  writeNote(...parts);
};
console.debug = note;
console.info = note;
console.log = note;
console.warn = note;
console.error = note;

// OpenTelemetry on, so the call carries a trace this script knows the id of.
const worker = registerWorker(undefined, {
  enableMetricsReporting: false,
  otel: { serviceName: "iii-workers-call" },
  workerName: `iii-workers-call-${process.pid}`,
});

// Failures are caught inside the span: a span that ends in a thrown error sends its stack, with
// this machine's paths, to the engine.
const outcome = await withSpan(`call ${functionId}`, {}, async (span) => {
  const { traceId } = span.spanContext();
  // On stderr, so stdout stays the result alone.
  writeNote(
    `trace ${traceId}\n  wide events: pnpm call engine::logs::list '{"trace_id":"${traceId}"}'`
  );
  try {
    const result = await worker.call<unknown, unknown>({
      function_id: functionId,
      payload: JSON.parse(rawPayload),
      timeoutMs: 15_000,
    });
    return { ok: true, result } as const;
  } catch (error) {
    return { error, ok: false } as const;
  }
});
await worker.shutdown();

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Object.entries(value).find(([name]) => name === key)?.[1]
    : undefined;

/** A failure as a person reads it: an iii-effect envelope decoded, anything else as iii sent it. */
const readable = (error: unknown): string => {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "error";
  const sent = error instanceof Error ? error.message : String(error);
  const message = sent.startsWith(`${code}: `)
    ? sent.slice(code.length + 2)
    : sent;
  if (!message.startsWith('{"iii-effect":')) {
    return `${code}: ${message}`;
  }
  try {
    const body: unknown = JSON.parse(message);
    const origin = String(field(body, "origin"));
    const own = field(body, "error");
    if (own !== undefined) {
      return `${origin}: ${String(field(own, "code"))}: ${String(field(own, "message"))}`;
    }
    const failure = field(body, "failure");
    const fields = Object.fromEntries(
      Object.entries(
        typeof failure === "object" && failure !== null ? failure : {}
      ).filter(([key]) => key !== "_tag")
    );
    return `${origin} failed with ${String(field(failure, "_tag"))} ${JSON.stringify(fields)}`;
  } catch {
    return `${code}: ${message}`;
  }
};

if (outcome.ok) {
  writeResult(JSON.stringify(outcome.result, null, 2));
} else {
  writeNote(readable(outcome.error));
  process.exitCode = 1;
}
