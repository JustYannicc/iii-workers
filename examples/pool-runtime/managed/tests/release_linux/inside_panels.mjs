// The SDK writes diagnostics to stdout. The runner accepts only fixed result records.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { Effect, Schedule } from "effect";
import { InvocationError, registerWorker } from "iii-sdk";

import { consoleWorker } from "../../../../../packages/iii-effect-ui/src/console.ts";
import { call } from "../../../../../packages/iii-effect/src/client-entry.ts";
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
import {
  ForecastRetry,
  GaugeRetry,
} from "../../../../../workers/gateway/src/team/panels-contract.ts";

const browserId = randomUUID();
const app = registerWorker("ws://127.0.0.1:39869", {
  enableMetricsReporting: false,
  otel: { enabled: false },
  workerName: `browser:${browserId}`,
});

// The browser receives the wire object. The Node SDK prefixes its message
// with the error code. Remove just that prefix, as iii-effect/sdk-client does.
const client = consoleWorker({
  browserId,
  async call(id, payload, options) {
    try {
      return await app.call({ function_id: id, payload, ...options });
    } catch (error) {
      if (error instanceof InvocationError) {
        const prefix = `${error.code}: `;
        if (error.message.startsWith(prefix)) {
          error.message = error.message.slice(prefix.length);
        }
      }
      throw error;
    }
  },
});

const known = new Set([
  "AssertionError",
  "CallFailed",
  "ERR_ASSERTION",
  "ClaudeWeeksUnavailable",
  "ForecastAdditionLimit",
  "ForecastBusy",
  "ForecastRefused",
  "ForecastRetry",
  "ForecastUnavailable",
  "GaugeFailure",
  "GaugeRetry",
  "PlanningStatusUnavailable",
  "TeamNotConfigured",
  "TIMEOUT",
  "TimeoutError",
  "UnexpectedTeamAnswer",
  "UsageUnavailable",
  "busy",
  "denied",
  "function_not_found",
  "invalid_input",
  "invalid_output",
  "invocation_failed",
  "redacted_failure",
  "timeout",
  "undecodable_failure",
]);

function failure(error) {
  return [
    error?._tag ?? error?.name,
    error?.code ?? error?.reason ?? error?._tag,
  ].map((part) => (known.has(part) ? part : "unknown"));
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

function checked(spec, result) {
  if (spec === teamPool) {
    assert.deepEqual(result, { protocol: 1, ready: true });
  }
  if (spec === teamGauges) {
    assert.equal(result.providers.length, 1);
    const [row] = result.providers;
    assert.equal(row.provider, "codex");
    assert.equal(row.state, "learning");
    assert.ok(Number.isSafeInteger(row.observedAt));
    return "learning";
  }
  if (spec === teamForecast) {
    assert.ok(result.enrolled > 0);
    assert.equal(result.stages.length, 2);
    for (const stage of result.stages) {
      assert.equal(stage.providers.length, 1);
      const [row] = stage.providers;
      assert.equal(row.provider, "codex");
      assert.equal(row.quality, "learning");
    }
    return "learning";
  }
  return "ok";
}

// A socket open alone does not prove the engine knows the app caller.
async function registered() {
  const end = Date.now() + 4000;
  while (Date.now() < end) {
    const { workers } = await app.call({
      function_id: "engine::workers::list",
      payload: {},
      timeoutMs: 3000,
    });
    if (
      workers.some(
        (row) =>
          row.name === `browser:${browserId}` && row.status === "connected"
      )
    ) {
      return;
    }
    await delay(40);
  }
  throw new Error("App registration not observed");
}

const pending = process.argv[2] === "--hold-tools";
try {
  await registered();
  for (const [spec, payload = {}] of pending ? [[teamTools]] : reads) {
    const name = spec.id.split("::").at(-1);
    try {
      const answer = await Effect.runPromise(
        call(spec, payload, { timeout: 25_000 }).pipe(
          Effect.retry({
            schedule: Schedule.spaced("10 seconds"),
            times: 1,
            while: (error) =>
              (error instanceof GaugeRetry || error instanceof ForecastRetry) &&
              error.reason === "busy",
          }),
          Effect.timeout("25 seconds"),
          Effect.match({
            onFailure: (error) => ({ error }),
            onSuccess: (value) => ({ value }),
          }),
          Effect.provide(client)
        )
      );
      if ("error" in answer) {
        throw answer.error;
      }
      process.stdout.write(`PANEL ${name} ${checked(spec, answer.value)}\n`);
    } catch (error) {
      const [tag, code] = failure(error);
      process.stdout.write(`PANEL ${name} failed ${tag} ${code}\n`);
      process.exitCode = 1;
    }
  }
} finally {
  await app.shutdown();
}
