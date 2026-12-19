// Calls every function once on the engine in III_URL, with the inputs the tests use, against the
// stand-in and live/fake.ts, and every planned function, which must refuse with NotOffered.
// Prints one line per function: its id, and ok or what failed.
//   node workers/google-admin/live/calls.ts
import { execFileSync } from "node:child_process";

import { Predicate, Schema } from "effect";

import { devices } from "../tests/cases/devices.ts";
import { people } from "../tests/cases/people.ts";
import { plannedCases } from "../tests/cases/planned.ts";
import { reports } from "../tests/cases/reports.ts";
import { workspace } from "../tests/cases/workspace.ts";
import { checkCallOutput } from "./call-output.ts";

let failed = 0;
for (const each of [...people, ...workspace, ...devices, ...reports]) {
  const input = JSON.stringify({ account: "work", ...each.input });
  try {
    const out = execFileSync("pnpm", ["-s", "call", each.contract.id, input], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const comparison = checkCallOutput(
      each.contract.returnsCredential !== undefined,
      out,
      Schema.decodeUnknownSync(Schema.Json)(each.output ?? { done: true })
    );
    console.log(
      `${each.contract.id} ${comparison.matches ? "ok" : `FAILED ${comparison.message ?? "output differed"}`}`
    );
    failed += comparison.matches ? 0 : 1;
  } catch (error) {
    failed += 1;
    console.log(`${each.contract.id} FAILED ${String(error).slice(0, 300)}`);
  }
}
for (const { contract, input } of plannedCases) {
  try {
    const given = JSON.stringify({ account: "work", ...input });
    execFileSync("pnpm", ["-s", "call", contract.id, given], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    failed += 1;
    console.log(`${contract.id} answered, but should refuse`);
  } catch (error) {
    const said = String(
      Predicate.hasProperty(error, "stderr") ? error.stderr : error
    );
    const refused = said.includes(`${contract.id} failed with NotOffered`);
    failed += refused ? 0 : 1;
    console.log(
      `${contract.id} ${refused ? "ok (NotOffered)" : `FAILED ${said.slice(0, 300)}`}`
    );
  }
}
process.exitCode = failed === 0 ? 0 : 1;
