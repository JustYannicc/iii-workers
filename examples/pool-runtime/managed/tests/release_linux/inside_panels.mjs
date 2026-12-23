// The SDK writes diagnostics to stdout. The runner accepts only fixed result records.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { Effect, Schedule } from "effect";
import { InvocationError, registerWorker } from "iii-sdk";

import { consoleWorker } from "../../../../../packages/iii-effect-ui/src/console.ts";
import { call } from "../../../../../packages/iii-effect/src/client-entry.ts";
import * as contracts from "../../../../../workers/gateway/src/contracts.ts";
import {
  ForecastRetry,
  GaugeRetry,
} from "../../../../../workers/gateway/src/team/panels-contract.ts";
import panels from "./panels.json" with { type: "json" };

const browserId = randomUUID();
// Through the console port a tab lives in the console's namespace and names the pool's.
const consolePort = process.argv[3] === "--console-port";
const pool = consolePort ? { namespace: "default" } : {};
const app = registerWorker(
  consolePort ? "ws://127.0.0.1:18375" : "ws://127.0.0.1:39869",
  {
    ...(consolePort ? { namespace: "console" } : {}),
    enableMetricsReporting: false,
    otel: { enabled: false },
    workerName: `browser:${browserId}`,
  }
);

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
  "LiveLimitsUnavailable",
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

// A managed pool withholds a failure's fields from a page and names its code in the message alone.
const withheld = (error) =>
  error?.code === "redacted_failure"
    ? /\(code (?<code>[A-Za-z_]+)\)/u.exec(error.message)?.groups?.code
    : undefined;

function failure(error) {
  return [
    error?._tag ?? error?.name,
    withheld(error) ?? error?.code ?? error?.reason ?? error?._tag,
  ].map((part) => (known.has(part) ? part : "unknown"));
}

const mode = process.argv[2];
const seeded = mode === "complete" || mode === "damaged";
const complete = mode === "complete";
const reads = panels.map(({ name, input, seeded: alternative, waiting }) => {
  const spec = Object.values(contracts).find(
    (item) => item?.id === `gateway::team::${name}`
  );
  assert.ok(spec);
  return [spec, seeded ? (alternative ?? input) : input, waiting];
});

// Each of two accounts spends six 1,000-point loads out of 10,000.
// Three people share that weekly demand. Each subscription supplies
// 8,000 points after the 20% reserve. No five-hour window binds.
const weekly = 2 * 6 * 1000;
const spare = 100 - (100 * weekly) / 20_000;
const required = (people) => Math.ceil((people * weekly) / (3 * 8000));

function checked(spec, result) {
  if (spec === contracts.teamPool) {
    assert.deepEqual(result, { protocol: 1, ready: true });
  }
  if (spec === contracts.teamGauges) {
    assert.equal(result.providers.length, 1);
    const [row] = result.providers;
    assert.equal(row.provider, "codex");
    assert.ok(Number.isSafeInteger(row.observedAt));
    assert.equal(row.state, complete ? "ready" : "learning");
    if (complete) {
      assert.equal(row.weeks, 4);
      assert.equal(row.reservePercent, 20);
      assert.equal(row.sparePercent, spare);
      assert.equal(row.bound, "weekly");
      return `ready ${row.sparePercent}`;
    }
    assert.ok(!("sparePercent" in row));
    return "learning";
  }
  if (spec === contracts.teamLiveLimits) {
    assert.ok(result.rows.every((row) => row.provider === "codex"));
  }
  if (spec === contracts.teamForecast) {
    assert.ok(result.enrolled > 0);
    if (seeded) assert.equal(result.enrolled, 3);
    assert.equal(result.stages.length, 2);
    for (const [i, stage] of result.stages.entries()) {
      assert.equal(stage.providers.length, 1);
      const [row] = stage.providers;
      assert.equal(row.provider, "codex");
      assert.equal(row.quality, complete ? "ready" : "learning");
      if (!seeded) continue;
      assert.equal(stage.headcount, 3 + 3 * i);
      assert.equal(row.paid, 2);
      assert.equal(row.healthy, 2);
      const count = required(stage.headcount);
      assert.equal(row.required, complete ? count : null);
      assert.equal(row.additional, complete ? count - 2 : null);
      if (!complete) {
        assert.equal(
          row.reason,
          "Fewer than two complete comparable periods are available"
        );
      }
    }
    return complete
      ? `ready ${result.stages.map((stage) => stage.providers[0].required).join(" ")}`
      : "learning";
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
  for (const [spec, payload = {}, waiting] of pending
    ? [[contracts.teamTools]]
    : reads) {
    const name = spec.id.split("::").at(-1);
    try {
      const answer = await Effect.runPromise(
        call(spec, payload, { ...pool, timeout: 25_000 }).pipe(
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
      if (waiting !== undefined && code === waiting) {
        process.stdout.write(`PANEL ${name} waiting\n`);
        continue;
      }
      process.stdout.write(`PANEL ${name} failed ${tag} ${code}\n`);
      process.exitCode = 1;
    }
  }
} finally {
  await app.shutdown();
}
