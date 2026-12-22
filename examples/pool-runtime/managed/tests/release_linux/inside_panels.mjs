// The SDK also writes connection diagnostics to stdout. Emit only fixed result records.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { decodeUnknownSync } from "effect/Schema";
import { registerWorker } from "iii-sdk";

import {
  teamClaudeWeeks,
  teamForecast,
  teamGauges,
  teamHealth,
  teamPlanningStatus,
  teamPool,
  teamTools,
  teamUsage,
} from "../../../../../workers/gateway/src/contracts.ts";

const app = registerWorker("ws://127.0.0.1:39869", {
  enableMetricsReporting: false,
  otel: { enabled: false },
  workerName: `browser:${randomUUID()}`,
});

const known = new Set([
  "CallFailed",
  "Denied",
  "ForecastAdditionLimit",
  "ForecastBusy",
  "ForecastRetry",
  "GaugeRetry",
  "InvalidInput",
  "InvocationError",
  "PlanningStatusUnavailable",
  "SchemaError",
  "TeamNotConfigured",
  "UnexpectedTeamAnswer",
  "UsageUnavailable",
  "denied",
  "function_not_found",
  "invalid_input",
  "invocation_failed",
  "timeout",
]);

function failure(error, id) {
  let tag = error?.name;
  let code = error?.code;
  try {
    const body = JSON.parse(error.message);
    if (body.origin === id) {
      tag = body.failure?._tag ?? tag;
      code = body.code ?? body.error?.code ?? code;
    }
  } catch {
    // Errors outside the contract carry no typed failure envelope.
  }
  return [tag, code].map((part) => (known.has(part) ? part : "unknown"));
}

const reads = [
  [teamPool],
  [teamHealth],
  [teamGauges],
  [teamClaudeWeeks],
  [teamTools],
  [teamUsage, { days: 7 }],
  [teamForecast, { teamSizes: [8] }],
  [teamPlanningStatus],
];

try {
  for (const [spec, payload = {}] of reads) {
    const name = spec.id.split("::").at(-1);
    try {
      const raw = await app.call({
        function_id: spec.id,
        payload,
        timeoutMs: 25_000,
      });
      const result = decodeUnknownSync(spec.json.output)(raw);
      if (spec === teamPool) {
        assert.deepEqual(result, { protocol: 1, ready: true });
      }
      process.stdout.write(`PANEL ${name} ok\n`);
    } catch (error) {
      const [tag, code] = failure(error, spec.id);
      process.stdout.write(`PANEL ${name} failed ${tag} ${code}\n`);
      process.exitCode = 1;
    }
  }
} finally {
  await app.shutdown();
}
