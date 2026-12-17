#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

// Only the restricted child reads the event. Never forward client environment
// variables, hook data or errors to either the uploader or the model.
const launch = () => {
  const client = process.argv.at(2);
  if (
    (client !== "codex" && client !== "claude") ||
    Number(process.versions.node.split(".")[0]) < 26
  ) {
    return;
  }
  const home = realpathSync(homedir());
  const folder = path.join(home, ".config", "pools");
  const counter = realpathSync(path.join(import.meta.dirname, "counter.mjs"));
  spawnSync(
    process.execPath,
    [
      "--permission",
      `--allow-fs-read=${counter}`,
      `--allow-fs-read=${folder}`,
      `--allow-fs-write=${path.join(folder, "counts")}`,
      counter,
      client,
    ],
    {
      env: { HOME: home },
      stdio: ["inherit", "ignore", "ignore"],
      timeout: 2000,
      killSignal: "SIGKILL",
    }
  );
};

try {
  launch();
} catch {
  // An optional count must never stop the original tool.
  process.exitCode = 0;
}
