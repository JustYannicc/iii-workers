// Calls every function once on the engine in III_URL, with the inputs the tests use, against the
// stand-in and live/fake.ts. Prints one line per function: its id, and ok or what failed.
//   node workers/google-admin/live/calls.ts
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

import { devices } from "../tests/cases/devices.ts";
import { people } from "../tests/cases/people.ts";
import { reports } from "../tests/cases/reports.ts";
import { workspace } from "../tests/cases/workspace.ts";

let failed = 0;
for (const each of [...people, ...workspace, ...devices, ...reports]) {
  const input = JSON.stringify({ account: "work", ...each.input });
  try {
    const out = execFileSync("pnpm", ["-s", "call", each.contract.id, input], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const answer = out.slice(out.indexOf("{"));
    const same = isDeepStrictEqual(
      JSON.parse(answer.slice(0, answer.lastIndexOf("}") + 1)),
      each.output ?? { done: true }
    );
    console.log(
      `${each.contract.id} ${same ? "ok" : `answered ${answer.trim()}`}`
    );
    failed += same ? 0 : 1;
  } catch (error) {
    failed += 1;
    console.log(`${each.contract.id} FAILED ${String(error).slice(0, 300)}`);
  }
}
process.exitCode = failed === 0 ? 0 : 1;
