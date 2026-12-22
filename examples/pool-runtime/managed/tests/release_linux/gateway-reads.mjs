// Harness arrangement, not an operator instruction. Publish only these reads
// on the separate loopback manager. Never replay a cached status.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";

import { registerWorker } from "iii-sdk";

const command = promisify(execFile);
const [target] = process.argv.slice(2);
const bridge = registerWorker("ws://127.0.0.1:39869", {
  workerName: "proof-reads",
  otel: { enabled: false },
  enableMetricsReporting: false,
});

for (const [id, input] of [
  ["pools::status", {}],
  ["watch::status", {}],
  ["watch::planning-status", {}],
  ["watch::forecast", { teamSizes: [] }],
  ["watch::gauges", {}],
  ["watch::claude-weeks", {}],
  ["ledger::usage::report", { days: 7 }],
  ["ledger::tools::report", {}],
]) {
  bridge.registerFunction(
    id,
    async () => {
      const engine = readFileSync(target, "ascii");
      if (engine === "starting" && id === "pools::status")
        return { protocol: 1, ready: false, reason: "starting" };
      if (!/^[0-9a-f]{64}$/u.test(engine)) throw new Error("No active task");
      const result = await command(
        "docker",
        [
          "exec",
          engine,
          "iii",
          "--no-update-check",
          "call",
          id,
          "--json",
          JSON.stringify(input),
          "--engine",
          "ws://127.0.0.1:39869",
          "--no-follow",
        ],
        { timeout: id === "pools::status" ? 1800 : 9000 }
      );
      return JSON.parse(result.stdout);
    },
    { description: "Read a fixed synthetic dashboard input", observable: false }
  );
}
