// Call one function on the engine and print the result.
//   pnpm call hello::greet '{"name":"Ada"}'
import { registerWorker } from "iii-sdk";

const [functionId, rawPayload = "{}"] = process.argv.slice(2);
if (functionId === undefined || functionId === "") {
  console.error("usage: pnpm call <function-id> [json-payload]");
  process.exit(2);
}

const worker = registerWorker(undefined, {
  enableMetricsReporting: false,
  otel: { enabled: false },
  workerName: `iii-workers-call-${process.pid}`,
});

try {
  const payload: unknown = JSON.parse(rawPayload);
  const result: unknown = await worker.call({
    function_id: functionId,
    payload,
    timeoutMs: 15_000,
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await worker.shutdown();
}
