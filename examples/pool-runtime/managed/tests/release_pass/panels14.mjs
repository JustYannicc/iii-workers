// Times the dial and the forecast as the page asks for them, against the installed Watch. Figures only.
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

import { Effect } from "effect";
import { InvocationError, registerWorker } from "iii-sdk";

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
  // A browser gets the failure as it was sent. The Node SDK puts its code in front, so that nobody recognises it.
  call: async (id, payload, options) => {
    try {
      return await app.call({ function_id: id, payload, ...options });
    } catch (error) {
      const prefix = `${error?.code}: `;
      if (error instanceof InvocationError && error.message.startsWith(prefix)) {
        error.message = error.message.slice(prefix.length);
      }
      throw error;
    }
  },
});
const say = (value) => {
  process.stdout.write(`FIGURES ${JSON.stringify(value)}\n`);
};
// A managed pool withholds a failure's fields and names its code in the message alone.
const word = (error) =>
  /\(code (?<code>[A-Za-z_]+)\)/u.exec(String(error?.message))?.groups.code ??
  String(error?.reason ?? error?.code ?? error?._tag ?? "failed").slice(0, 60);
const timed = async (name, spec, payload, summary, beside) => {
  // The minute's own plan holds the one planning slot. Its turn is not this question's time.
  // How long somebody is told "busy" is a figure of its own.
  const asked = performance.now();
  for (let tries = 1; ; tries += 1) {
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
    if (answer.error === "busy" && began - asked < 90_000) {
      await delay(500);
      continue;
    }
    say({
      name,
      seconds,
      tries,
      busy: Math.round((began - asked) / 100) / 10,
      ...("value" in answer
        ? {
            answer: summary(answer.value),
            ...(beside && { accounts: beside(answer.value) }),
          }
        : { error: answer.error }),
    });
    return;
  }
};
const dials = ({ providers }) =>
  providers.map(
    (row) =>
      `${row.provider} ${row.state} ${row.sparePercent ?? "-"}${row.largeRequests ? " ABOUT" : ""}${row.upperBound ? " AT MOST" : ""}${row.signedOut ? " SIGNED OUT" : ""}${row.reason ? ` REASON ${row.reason}` : ""}`
  );
const plans = ({ stages }) =>
  stages.map((stage) =>
    stage.providers
      .map(
        (row) =>
          `${row.provider} ${row.quality} ${row.required}${row.minimumAccounts === undefined ? "" : ` AT LEAST ${row.minimumAccounts}`}${row.reason ? ` REASON ${row.reason}` : ""}`
      )
      .join(", ")
  );
// "9 healthy, 10 paid" beside each provider. It changes with an account that waits, so it isn't one of the figures.
const accounts = ({ stages }) =>
  Object.fromEntries(
    stages[0].providers.map((row) => [row.provider, [row.healthy, row.paid]])
  );
try {
  await delay(1500);
  // The page's own questions, word for word (workers/gateway/ui/src/team/panels-state.ts).
  const page = {
    apart: true,
    gaps: true,
    largeRequests: true,
    minimumAccounts: true,
    singleAddition: true,
  };
  const dial = {
    accounts: true,
    apart: true,
    bounds: true,
    gaps: true,
    largeRequests: true,
    live: true,
    speed: true,
    subscriptions: true,
  };
  await timed("dial", teamGauges, dial, dials);
  await timed("forecast", teamForecast, { ...page, teamSizes: [] }, plans, accounts);
  await timed("forecast +20", teamForecast, { ...page, teamSizes: [20] }, plans);
  await timed("planning status", teamPlanningStatus, {}, (value) => value);
} finally {
  await app.shutdown();
}
