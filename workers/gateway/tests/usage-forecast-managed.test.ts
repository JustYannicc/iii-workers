// gateway::usage::forecast in a managed pool is still the ordinary Gateway's own usage forecast:
// a median over the history file this Gateway imports. Its code reaches no pool source and no team
// module, so it cannot hand on a pool's capacity or its members' usage. What the history file
// holds is the deployment's choice of usage manager; who can call it is iii's access model
// (administrators only) and the agent deny. Held here by what the handler's module can reach.
import assert from "node:assert/strict";

import { build } from "esbuild";
import { test } from "vitest";

const reachable = async (entry: string) => {
  const { metafile } = await build({
    bundle: true,
    entryPoints: [entry],
    format: "esm",
    logLevel: "silent",
    metafile: true,
    packages: "bundle",
    platform: "node",
    write: false,
  });
  return Object.keys(metafile.inputs);
};

// Every source of pool data, and the team side of the Gateway that reads them.
const poolSources = [
  /workers\/(?:watch|ledger|access|pools)\//u,
  /packages\/(?:health-contract|managed-contract|pool-routing|pools-tools|pool-restore)\//u,
  /workers\/gateway\/src\/team\//u,
  /node_modules\/(?:watch|ledger|access|pools|health-contract|managed-contract)\//u,
];

test("the usage forecast's handler reaches no pool source and no team module", async () => {
  const inputs = await reachable("src/usage/history-handlers.ts");
  assert.ok(
    inputs.some((input) => input.endsWith("src/usage/forecast.ts")),
    "the handler's own forecast is among its inputs"
  );
  assert.deepEqual(
    inputs.filter((input) => poolSources.some((source) => source.test(input))),
    []
  );
});

test("the team forecast does reach Watch's contract, so the check above would see one", async () => {
  const inputs = await reachable("src/team/panel-forecast.ts");
  assert.ok(
    inputs.some((input) =>
      input.endsWith("packages/health-contract/src/forecast.ts")
    )
  );
});
