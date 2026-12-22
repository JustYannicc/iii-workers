// What the machine's environment makes of client-auth at start: everything missing or unusable
// leaves nobody admitted, and the log says why without quoting the file.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ConfigProvider, Effect, Layer, Logger } from "effect";
import { onTestFinished, test } from "vitest";

import { Deployment, deploymentLayer } from "../src/deployment.ts";

const fileHolding = (text: string) => {
  const folder = mkdtempSync(path.join(tmpdir(), "client-auth-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const file = path.join(folder, "grantable.json");
  writeFileSync(file, text);
  return file;
};

const started = async (env: Record<string, string>) => {
  const said: string[] = [];
  const logger = Logger.make(({ message }) => {
    said.push(JSON.stringify(message));
  });
  const deployment = await Effect.runPromise(
    Deployment.pipe(
      Effect.provide(
        deploymentLayer.pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
          Layer.provide(Logger.layer([logger]))
        )
      )
    )
  );
  return { deployment, said: said.join("\n") };
};

test("an empty environment names no proxy and grants nothing", async () => {
  const { deployment } = await started({});
  assert.equal(deployment.proxy, undefined);
  assert.equal(deployment.grantable.size, 0);
});

test("reads the proxy's name and the grantable list", async () => {
  const { deployment } = await started({
    CLIENT_AUTH_GRANTABLE_FILE: fileHolding('["secrets::lend::ask"]'),
    CLIENT_AUTH_PROXY: " rbac-proxy-clients ",
  });
  assert.equal(deployment.proxy, "rbac-proxy-clients");
  assert.deepEqual([...deployment.grantable], [["secrets::lend::ask", "none"]]);
});

test("a file that is no grantable list grants nothing and is never quoted in the log", async () => {
  const text = "not-a-list-but-somebodys-key";
  const { deployment, said } = await started({
    CLIENT_AUTH_GRANTABLE_FILE: fileHolding(text),
  });
  assert.equal(deployment.grantable.size, 0);
  assert.ok(said.includes("no client is admitted"), said);
  assert.ok(!said.includes(text.slice(0, 8)), said);
});

test("a missing file, or one naming a held-back function, grants nothing", async () => {
  const missing = await started({
    CLIENT_AUTH_GRANTABLE_FILE: path.join(tmpdir(), "client-auth-no-such-file"),
  });
  assert.equal(missing.deployment.grantable.size, 0);
  const held = await started({
    CLIENT_AUTH_GRANTABLE_FILE: fileHolding(
      '["secrets::lend::ask", "secrets::resolve"]'
    ),
  });
  assert.equal(held.deployment.grantable.size, 0);
});
