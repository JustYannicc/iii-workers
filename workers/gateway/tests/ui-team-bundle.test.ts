import assert from "node:assert/strict";

import { workerUiExternalsPlugin } from "@iii-dev/console-ui/build-worker-ui";
import { build } from "esbuild";
import { test } from "vitest";

test("the Models page bundles only gateway function ids", async () => {
  const { outputFiles } = await build({
    bundle: true,
    entryPoints: ["ui/page.tsx"],
    format: "esm",
    jsx: "automatic",
    minify: true,
    plugins: [workerUiExternalsPlugin()],
    write: false,
  });
  const page = outputFiles[0]?.text ?? "";
  const ids = [
    ...page.matchAll(/["'`](?<id>[a-z0-9_-]+(?:::[a-z0-9_-]+)+)["'`]/gu),
  ].map((match) => match.groups?.id ?? "");
  assert.ok(ids.includes("gateway::team::claude-weeks"));
  assert.ok(ids.includes("gateway::team::pool"));
  assert.ok(ids.includes("gateway::team::planning-status"));
  assert.ok(ids.includes("gateway::team::tools"));
  assert.ok(ids.includes("gateway::team::live-limits"));
  assert.ok(ids.includes("gateway::team::gauges"));
  assert.ok(!page.includes("happy-dom"));
  assert.ok(ids.includes("gateway::team::forecast"));
  assert.deepEqual(
    ids.filter((id) => !id.startsWith("gateway::")),
    []
  );
});
