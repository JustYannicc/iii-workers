// The dial and the forecast as the dashboard asks for them, printed as they are.
// The SDK writes diagnostics to stdout, so each record starts with its own word.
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

const browserId = randomUUID();
const app = registerWorker("ws://127.0.0.1:39869", {
  enableMetricsReporting: false,
  otel: { enabled: false },
  workerName: `browser:${browserId}`,
});

// The browser receives the wire object. The Node SDK prefixes its message
// with the error code.
const client = consoleWorker({
  browserId,
  async call(id, payload, options) {
    try {
      return await app.call({ function_id: id, payload, ...options });
    } catch (error) {
      const prefix = `${error?.code}: `;
      if (
        error instanceof InvocationError &&
        error.message.startsWith(prefix)
      ) {
        error.message = error.message.slice(prefix.length);
      }
      throw error;
    }
  },
});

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

const word = (value) =>
  /^[A-Za-z_]{1,40}$/u.test(String(value)) ? value : "unknown";
const busy = (error) =>
  (error instanceof GaugeRetry || error instanceof ForecastRetry) &&
  error.reason === "busy";

try {
  await registered();
  for (const [name, spec, payload] of [
    ["gauges", contracts.teamGauges, {}],
    ["forecast", contracts.teamForecast, { teamSizes: [3] }],
  ]) {
    assert.ok(spec);
    const answer = await Effect.runPromise(
      call(spec, payload, { timeout: 25_000 }).pipe(
        Effect.retry({
          schedule: Schedule.spaced("10 seconds"),
          times: 1,
          while: busy,
        }),
        Effect.timeout("25 seconds"),
        Effect.match({
          onFailure: (error) => ({ error }),
          onSuccess: (value) => ({ value }),
        }),
        Effect.provide(client)
      )
    );
    process.stdout.write(
      "error" in answer
        ? `PANEL ${name} failed ${word(answer.error?._tag)} ${word(answer.error?.code ?? answer.error?.reason)}\n`
        : `PANEL ${name} ${JSON.stringify(answer.value)}\n`
    );
  }
} finally {
  await app.shutdown();
}
