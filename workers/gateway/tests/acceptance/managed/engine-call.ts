import type { Schema } from "effect";
// The harness's own iii client: calls one function on the scratch engine and
// returns its whole answer. Only for synthetic setup data and engine telemetry;
// the drill payloads never pass through here.
import { registerWorker } from "iii-sdk";

export const engineClient = (
  url: string,
  name = `proof-harness-${process.pid}`
) => {
  const worker = registerWorker(url, {
    enableMetricsReporting: false,
    otel: { serviceName: name },
    workerName: name,
  });
  return {
    call: async <A = unknown>(
      id: string,
      payload: Schema.JsonObject,
      timeoutMs = 15_000
    ) => await worker.call<unknown, A>({ function_id: id, payload, timeoutMs }),
    close: async () => {
      await worker.shutdown?.();
    },
  };
};
