// What the Models page reads about limits, as one line of made-up figures.
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { registerWorker } from "iii-sdk";

const browserId = randomUUID();
const app = registerWorker("ws://127.0.0.1:39869", {
  enableMetricsReporting: false,
  otel: { enabled: false },
  workerName: `browser:${browserId}`,
});
const ask = (function_id, payload = {}) =>
  app.call({ function_id, payload, timeoutMs: 20_000 });
try {
  for (let i = 0; i < 100; i += 1) {
    const { workers } = await ask("engine::workers::list");
    if (
      workers.some(
        (row) =>
          row.name === `browser:${browserId}` && row.status === "connected"
      )
    )
      break;
    await delay(40);
  }
  const found = {};
  for (const name of ["live-limits", "claude-weeks", "health"]) {
    try {
      found[name] = await ask(`gateway::team::${name}`);
    } catch {
      // A young pool has no balances yet. The caller waits for them.
    }
  }
  process.stdout.write(`\nLIFE ${JSON.stringify(found)}\n`);
} finally {
  await app.shutdown();
}
