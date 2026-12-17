import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { freePort, poll } from "../../../../scripts/engine-process.ts";
import { repoRoot } from "../../../../scripts/scratch-engine.ts";
import { checkCanaries, marker } from "./privacy.ts";
import { model, origin, provider } from "./provider.ts";
import { launch, scratch } from "./scratch.ts";

const run = async () => {
  await using scope = new AsyncDisposableStack();
  const upstream = await provider(scope);
  const proxyPort = await freePort([]);
  const door = await freePort([proxyPort]);
  const url = origin(proxyPort);
  const engine = await scratch(scope, {
    listen: `127.0.0.1:${door}`,
    capacitySampleMinutes: 0,
    instances: [{ name: "test", url, managementKey: "secret://UNUSED" }],
  });
  const { cwd } = engine;
  const canaries = {
    rejected: marker(),
    ...upstream.canaries,
    client: marker(),
    session: marker(),
  };
  const config = {
    "config-version": 8,
    access: { "api-keys": [canaries.client] },
    server: {
      host: "127.0.0.1",
      port: proxyPort,
      "kv-store": { disabled: true },
    },
    management: {
      "disable-control-panel": true,
      "disable-auto-update-panel": true,
    },
    routing: { retry: { "request-retry": 0 } },
    oauth: { "auth-dir": path.join(cwd, "auth") },
    "api-keys": {
      "openai-compatibility": [
        {
          name: "synthetic",
          "base-url": `${origin(upstream.port)}/v1`,
          keys: [{ "api-key": canaries.account }],
          models: [{ name: model, alias: model }],
        },
      ],
    },
  };
  writeFileSync(path.join(cwd, "config.yaml"), JSON.stringify(config), {
    mode: 0o600,
  });
  execFileSync(
    "go",
    ["install", "github.com/router-for-me/CLIProxyAPI/v8/cmd/server@v8.1.29"],
    { cwd, env: { ...process.env, GOBIN: cwd }, stdio: "pipe" }
  );
  const start = async () =>
    await launch(scope, engine, "proxy", proxyPort, path.join(cwd, "server"), [
      "--local-model",
      "--config",
      "config.yaml",
    ]);
  const proxy = await start();
  const gateway = await launch(
    scope,
    engine,
    "gateway",
    door,
    process.execPath,
    [path.join(repoRoot, "workers/gateway/src/index.ts")],
    {
      GATEWAY_DATA_DIR: cwd,
      GATEWAY_INSTANCES: JSON.stringify({ test: { trafficOrigin: url } }),
      III_URL: engine.url,
    }
  );
  const request = async (key: string, stream: boolean) =>
    await fetch(`${origin(door)}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "x-session-id": canaries.session,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: canaries.prompt }],
        stream,
      }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
  const complete = async () => {
    const response = await request(canaries.client, false);
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.ok(body.includes(canaries.reply));
  };
  const unauthorized = await request(canaries.rejected, false);
  assert.equal(unauthorized.status, 401);
  assert.deepEqual(upstream.attempts, []);
  await complete();
  const stream = await request(canaries.client, true);
  assert.equal(stream.status, 200);
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined =
    stream.body?.getReader();
  assert.ok(reader);
  const first = async (prefix: string): Promise<void> => {
    const chunk = await reader.read();
    assert.ok(!chunk.done);
    const body = prefix + new TextDecoder().decode(chunk.value);
    if (!body.includes(canaries.reply)) {
      await first(body);
    }
  };
  await first("");
  await proxy.stop();
  await assert.rejects(reader.read(), TypeError);
  const unavailable = await request(canaries.client, false);
  assert.equal(unavailable.status, 502);
  const replacement = await start();
  await complete();
  assert.deepEqual(upstream.attempts, [true, true, true]);
  await replacement.stop();
  const logs = await poll(
    () => {
      const lines = engine.read("logs");
      const turns = lines.filter(
        (line) =>
          line.includes('"iii.function":"gateway::turn"') &&
          line.includes('"evlog.wide_event":true')
      );
      return turns.length === 5 &&
        turns.filter((line) => line.includes(model)).length === 3
        ? lines
        : undefined;
    },
    250,
    Date.now() + 10_000
  );
  assert.ok(logs, "Expected five gateway turns, three with a model");
  await gateway.stop();
  const spans = await poll(
    () => {
      const lines = engine.read("spans");
      return lines.filter((line) =>
        line.includes('"name":"call gateway::turn"')
      ).length === 5
        ? lines
        : undefined;
    },
    250,
    Date.now() + 10_000
  );
  assert.ok(spans, "Expected five gateway turn spans");
  checkCanaries("engine logs", engine.read("logs").join("\n"), canaries);
  checkCanaries("engine spans", spans.join("\n"), canaries);
  checkCanaries("gateway", gateway.output(), canaries);
  checkCanaries("proxy", proxy.output(), canaries);
};
await run();
process.stdout.write("Personal gateway acceptance passed\n");
