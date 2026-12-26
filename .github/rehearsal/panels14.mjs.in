// Times the dial and the forecast as the page asks for them, against the installed Watch. Figures only.
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

import { Effect } from "effect";
import { registerWorker } from "iii-sdk";

import { consoleWorker } from "../../../../../packages/iii-effect-ui/src/console.ts";
import { call } from "../../../../../packages/iii-effect/src/client-entry.ts";
import {
  teamForecast,
  teamGauges,
  teamPlanningStatus,
} from "../../../../../workers/gateway/src/contracts.ts";

const browserId = randomUUID();
const app = registerWorker("ws://127.0.0.1:39869", {
  enableMetricsReporting: false,
  otel: { enabled: false },
  workerName: `browser:${browserId}`,
});
const client = consoleWorker({
  browserId,
  call: async (id, payload, options) =>
    await app.call({ function_id: id, payload, ...options }),
});
const say = (value) => {
  process.stdout.write(`FIGURES ${JSON.stringify(value)}\n`);
};
const word = (error) =>
  String(error?.reason ?? error?.code ?? error?._tag ?? "failed").slice(0, 60);
const timed = async (name, spec, payload, summary) => {
  // The minute's own plan holds the one planning slot. Its turn is not this question's time.
  for (let tries = 1; tries <= 6; tries += 1) {
    const began = performance.now();
    const answer = await Effect.runPromise(
      call(spec, payload, { timeout: 25_000 }).pipe(
        Effect.match({
          onFailure: (error) => ({ error: word(error) }),
          onSuccess: (value) => ({ value }),
        }),
        Effect.provide(client)
      )
    );
    const seconds = Math.round((performance.now() - began) / 10) / 100;
    if (answer.error === "busy" && tries < 6) {
      await delay(4000);
      continue;
    }
    say({
      name,
      seconds,
      tries,
      ...("value" in answer
        ? { answer: summary(answer.value) }
        : { error: answer.error }),
    });
    return;
  }
};
const dials = ({ providers }) =>
  providers.map((row) => `${row.provider} ${row.state} ${row.sparePercent ?? "-"}`);
const plans = ({ stages }) =>
  stages.map((stage) =>
    stage.providers
      .map((row) => `${row.provider} ${row.quality} ${row.required}`)
      .join(", ")
  );
try {
  await delay(1500);
  await timed("dial", teamGauges, {}, dials);
  await timed("forecast", teamForecast, { teamSizes: [] }, plans);
  await timed("forecast +20", teamForecast, { teamSizes: [20] }, plans);
  await timed("forecast +8 +12", teamForecast, { teamSizes: [8, 12] }, plans);
  await timed(
    "forecast +50 alone",
    teamForecast,
    { singleAddition: true, teamSizes: [50] },
    plans
  );
  await timed("planning status", teamPlanningStatus, {}, (value) => value);
} finally {
  await app.shutdown();
}
