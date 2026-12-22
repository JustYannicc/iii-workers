// Read the same contracts as a console tab, in the disposable task's network namespace.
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

const read = async (spec, payload = {}) => {
  const result = await app.call({
    function_id: spec.id,
    payload,
    timeoutMs: 25_000,
  });
  return decodeUnknownSync(spec.json.output)(result);
};

try {
  assert.deepEqual(await read(teamPool), { protocol: 1, ready: true });
  await read(teamHealth);
  await read(teamGauges);
  await read(teamClaudeWeeks);
  await read(teamTools);
  await read(teamUsage, { days: 7 });
  await read(teamForecast, { teamSizes: [8] });
  await read(teamPlanningStatus);
  process.stdout.write("APP_PANELS_PASS\n");
} finally {
  await app.shutdown();
}
