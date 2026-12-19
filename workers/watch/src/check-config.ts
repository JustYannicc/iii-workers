import { readFileSync } from "node:fs";

import { parseWatchConfig } from "./policy-config.ts";

const main = () => {
  if (process.argv.length !== 2) {
    process.stderr.write("Expected Watch JSON on stdin and no arguments.\n");
    return 2;
  }
  try {
    if (parseWatchConfig(readFileSync(0, "utf-8")) === null) {
      process.stderr.write("Invalid Watch configuration.\n");
      return 1;
    }
    process.stdout.write("Watch configuration accepted.\n");
    return 0;
  } catch {
    process.stderr.write("Cannot read Watch configuration.\n");
    return 2;
  }
};

if (import.meta.main) {
  process.exitCode = main();
}
