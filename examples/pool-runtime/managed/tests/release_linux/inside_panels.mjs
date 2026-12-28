// The SDK writes diagnostics to stdout. The runner accepts only fixed result records.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { Effect, Schedule } from "effect";
import { InvocationError, registerWorker } from "iii-sdk";

import {
  largeRequests,
  missingMinutes,
} from "../../../../../packages/health-contract/src/forecast-view.ts";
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

// Each of two accounts spends six requests of 925 points out of 10,000 a week.
// Three people share that weekly demand. Each subscription supplies
// 8,000 points after the 20% reserve. No five-hour window binds, though a
// request takes 2,300 points of one. No figure lies on a threshold, where the
// estimate for what nobody saw at the end of a period could tip it.
const weekly = 2 * 6 * 925;
// Codex answers in whole percents, which can hide one more in each period. It counts
// at the period's last answer, and a period ends in the week after it began. So the
// newest week counts it twice: for the period before, and for its own, which the
// readings end in. The weeks before it count it once.
const spareWith = (periods) =>
  Math.floor(100 - (100 * (weekly + periods * 2 * 100)) / 20_000);
const spare = spareWith(complete ? 2 : 1);
const paid = 2;
// With a five-hour limit the forecast names what the week alone needs, and no exact
// number. Three people need 1.4 accounts, six need 2.8.
const least = (people) => Math.ceil((people * weekly) / (3 * 8000));
// A quarter missing from the newest week leaves three complete weeks of the
// same use. Whatever the fourth used can only lower the spare share, so theirs is
// the most there is. The least stays the same.

function checked(spec, result) {
  if (spec === contracts.teamPool) {
    assert.deepEqual(result, { protocol: 1, ready: true });
  }
  if (spec === contracts.teamGauges) {
    assert.equal(result.providers.length, 1);
    const [row] = result.providers;
    assert.equal(row.provider, "codex");
    assert.ok(Number.isSafeInteger(row.observedAt));
    if (!seeded) {
      assert.equal(row.state, "learning");
      assert.ok(!("sparePercent" in row));
      return "learning";
    }
    assert.equal(row.state, complete ? "ready" : "limited");
    assert.equal(row.weeks, complete ? 4 : 3);
    assert.equal(row.upperBound, complete ? undefined : true);
    assert.equal(row.gap, complete ? undefined : true);
    assert.equal(row.reservePercent, 20);
    assert.equal(row.sparePercent, spare);
    assert.equal(row.bound, "weekly");
    assert.equal(row.largeRequests, true);
    return `${complete ? "about" : "bound"} ${row.sparePercent}`;
  }
  if (spec === contracts.teamLiveLimits) {
    assert.ok(result.rows.every((row) => row.provider === "codex"));
  }
  if (spec === contracts.teamForecast) {
    assert.ok(result.enrolled > 0);
    if (seeded) assert.equal(result.enrolled, 3);
    assert.equal(result.stages.length, 2);
    const rows = result.stages.map(({ providers }) => {
      assert.equal(providers.length, 1);
      assert.equal(providers[0].provider, "codex");
      return providers[0];
    });
    if (!seeded) {
      assert.ok(rows.every((row) => row.quality === "learning"));
      return "learning";
    }
    for (const [i, row] of rows.entries()) {
      const people = 3 + 3 * i;
      assert.equal(result.stages[i].headcount, people);
      assert.equal(row.paid, paid);
      assert.equal(row.healthy, paid);
      // A minimum and never a count to buy.
      assert.equal(row.quality, "review");
      // Nothing was refused in the damaged week. Only a quarter is missing.
      assert.equal(row.reason, complete ? largeRequests : missingMinutes);
      assert.equal(row.required, null);
      assert.equal(row.additional, null);
      assert.equal(row.exactNotComputed, true);
      assert.equal(row.minimumAccounts, least(people));
    }
    return `minimum ${rows.map((row) => row.minimumAccounts).join(" ")}`;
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
