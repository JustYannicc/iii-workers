// Harness arrangement, not an operator instruction. Publish only status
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

bridge.registerFunction(
  "pools::status",
  async () => {
    const engine = readFileSync(target, "ascii");
    if (engine === "starting")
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
        "pools::status",
        "--engine",
        "ws://127.0.0.1:39869",
        "--no-follow",
      ],
      { timeout: 1800 }
    );
    return JSON.parse(result.stdout);
  },
  { description: "Read the synthetic pool status", observable: false }
);
