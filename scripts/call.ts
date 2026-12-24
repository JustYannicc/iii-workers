// Call one function on the engine, print its safe result and the trace id for its wide events.
import { withSpan } from "@iii-dev/helpers/observability";
import * as Schema from "effect/Schema";
import { registerWorker } from "iii-sdk";

import { STATUS_FUNCTION } from "../packages/iii-effect-adapters/src/manager-token.ts";
import {
  parseCallArguments,
  runParsedCall,
  withManagerToken,
} from "./call-command.ts";
import { exitUnlessScratch } from "./scratch-engine.ts";

const args = process.argv.slice(2);
const stdoutIsTTY = process.stdout.isTTY;
const parsed = await parseCallArguments(args, stdoutIsTTY);
if (parsed.tag === "invalid") {
  process.stderr.write(`${parsed.message}\n`);
  process.exit(parsed.exitCode);
}

// Only this worktree's scratch engine, unless III_ALLOW_SHARED_ENGINE=1.
exitUnlessScratch();

// The command prints its result and safe notes explicitly. Suppress library console output so an
// SDK or exporter cannot add an unreviewed request or response body to this process's output.
const discard = () => {
  process.stderr.write("");
};
console.debug = discard;
console.info = discard;
console.log = discard;
console.warn = discard;
console.error = discard;

const worker = registerWorker(undefined, {
  enableMetricsReporting: false,
  otel: { serviceName: "iii-workers-call" },
  workerName: `iii-workers-call-${process.pid}`,
});

const status = await runParsedCall(parsed.call, {
  call: async (functionId, payload) => {
    const result = await worker.call<unknown, unknown>({
      function_id: functionId,
      // Added here, after the payload was shown.
      payload: await withManagerToken(functionId, payload, async () =>
        Schema.decodeUnknownSync(Schema.Json)(
          await worker.call<unknown, unknown>({
            function_id: STATUS_FUNCTION,
            payload: {},
            timeoutMs: 3000,
          })
        )
      ),
      timeoutMs: 15_000,
    });
    return result === undefined
      ? undefined
      : Schema.decodeUnknownSync(Schema.Json)(result);
  },
  runWithSpan: async (name, run) =>
    await withSpan(
      name,
      {},
      async (span) => await run(span.spanContext().traceId)
    ),
  stdoutIsTTY,
  writeStderr: (line) => {
    process.stderr.write(`${line}\n`);
  },
  writeStdout: (line) => {
    process.stdout.write(`${line}\n`);
  },
});
await worker.shutdown();
process.exitCode = status;
