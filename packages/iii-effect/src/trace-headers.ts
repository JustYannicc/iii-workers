// A request a worker sends carries no trace context, one to the engine's own http worker included.
// Calls between workers go through the engine and keep theirs: they are not HTTP requests from
// these clients.
//
// Two clients would add it:
// - Effect's HTTP client puts `traceparent` and `b3` on every request it sends
//   (`HttpClient.TracerPropagationEnabled`, on by default). That hands every outside service the
//   same trace id for everything one call chain touched, and nothing outside the engine needs it.
// - The SDK's helpers patch the global `fetch` (on by default): every request gets `traceparent`
//   and the caller's whole `baggage`, whatever host it goes to, and the patch records each
//   request's url.full and url.query, unredacted.
import { Layer, Option } from "effect";
import { HttpClient } from "effect/http";
import type { InitOptions } from "iii-sdk";

import { queryRedaction } from "./query-redaction.ts";

/** Effect's HTTP client sends no `traceparent` or `b3` header. */
export const noTraceHeadersOut: Layer.Layer<never> = Layer.succeed(
  HttpClient.TracerPropagationEnabled,
  false
);

/** What every worker's outbound HTTP runs with: no trace headers, and query values redacted when payloads are off. */
export const outboundHttp: Layer.Layer<never> = Layer.merge(
  noTraceHeadersOut,
  queryRedaction
);

/**
 * The SDK's telemetry for a worker: its spans carry its name, unless `OTEL_SERVICE_NAME` says
 * otherwise, and the helpers' fetch patch is off. Effect's own client span still records each
 * request, every query value redacted when payloads are off.
 */
export const sdkTelemetry = (
  worker: {
    readonly name: string;
    readonly version: string;
    readonly telemetry?: boolean;
  },
  serviceName: Option.Option<string>
): NonNullable<InitOptions["otel"]> =>
  worker.telemetry === false
    ? { enabled: false, metricsEnabled: false }
    : {
        fetchInstrumentationEnabled: false,
        serviceName: Option.getOrElse(serviceName, () => worker.name),
        serviceVersion: worker.version,
      };
