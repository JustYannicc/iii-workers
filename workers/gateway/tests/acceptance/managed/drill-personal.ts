import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { freePort } from "../../../../../scripts/engine-process.ts";
import type { Run } from "./context.ts";
import { keyFrom, repo } from "./context.ts";
import { upstream, checkTeamAbsence } from "./personal-fixture.ts";
import { start, until } from "./processes.ts";

// Personal traffic stays identical with the pools worker available. The ordinary
// Gateway receives no team settings, and relays to a real CLIProxyAPI process
// with a synthetic local upstream. Start 1 runs without Pools. Start 2 runs
// after the real Pools worker is ready. Compare stable response bytes, then
// inspect the database, Gateway events and traces for team data.
// Keep the same order on both runs. The upstream fixture is deterministic, and
// only one Gateway can own the worker name on an engine at a time.
const REQUESTS = [
  { name: "models", method: "GET", path: "/models" },
  {
    name: "chat",
    method: "POST",
    path: "/chat/completions",
    body: {
      model: "proof-model",
      messages: [{ role: "user", content: "say ok" }],
    },
  },
  {
    name: "chat-stream",
    method: "POST",
    path: "/chat/completions",
    body: {
      model: "proof-model",
      stream: true,
      messages: [{ role: "user", content: "say ok" }],
    },
  },
  {
    name: "unknown-model",
    method: "POST",
    path: "/chat/completions",
    body: {
      model: "proof-no-such-model",
      messages: [{ role: "user", content: "x" }],
    },
  },
  { name: "no-key", method: "GET", path: "/models", anonymous: true },
] as const;

interface CapturedResponse {
  readonly status: number;
  readonly headers: string;
  readonly body: Buffer;
}
const VOLATILE_HEADERS = new Set([
  "date",
  "traceparent",
  "x-request-id",
  "x-trace-id",
  "x-cpa-trace-id",
]);
const stopProxy = async (
  child: ReturnType<typeof spawn>,
  closed: Promise<readonly unknown[]>
) => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }, 15_000);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
    return;
  }
  await closed;
};

const capture = async (base: string, key: string, out: string) => {
  mkdirSync(out, { recursive: true });
  const results: Record<string, CapturedResponse> = {};
  const captureOne = async (request: (typeof REQUESTS)[number]) => {
    const headers = new Headers({ "content-type": "application/json" });
    if (!("anonymous" in request)) {
      headers.set("authorization", `Bearer ${key}`);
    }
    const options: RequestInit = {
      method: request.method,
      headers,
      signal: AbortSignal.timeout(30_000),
    };
    if ("body" in request) {
      options.body = JSON.stringify(request.body);
    }
    const response = await fetch(`${base}${request.path}`, {
      ...options,
    });
    const body = Buffer.from(await response.arrayBuffer());
    const kept = [...response.headers.entries()]
      .flatMap(([name, value]) =>
        VOLATILE_HEADERS.has(name) ? [] : [`${name}: ${value}`]
      )
      .toSorted();
    results[request.name] = {
      status: response.status,
      headers: kept.join("\n"),
      body,
    };
    writeFileSync(path.join(out, `${request.name}.body`), body);
    writeFileSync(
      path.join(out, `${request.name}.meta.txt`),
      [`status: ${response.status}`, ...kept].join("\n")
    );
  };
  const captureFrom = async (index: number): Promise<void> => {
    const request = REQUESTS[index];
    if (request) {
      await captureOne(request);
      await captureFrom(index + 1);
    }
  };
  await captureFrom(0);
  return results;
};

const gatewayEnvironment = (
  engineUrl: string,
  gatewayData: string,
  origin: string
): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  III_URL: engineUrl,
  GATEWAY_DATA_DIR: gatewayData,
  GATEWAY_INSTANCES: JSON.stringify({ proof: { trafficOrigin: origin } }),
});

const startGateway = async (
  run: Run,
  label: string,
  door: number,
  gatewayEnv: NodeJS.ProcessEnv
) => {
  const gateway = await start(
    `gateway-${label}`,
    [path.join(repo, "workers/gateway/src/index.ts")],
    {
      cwd: path.join(repo, "workers/gateway"),
      env: gatewayEnv,
      log: path.join(run.runDir, `gateway-${label}.log`),
    }
  );
  await until(
    `gateway ${label} listening`,
    () => {
      if (!gateway.running()) {
        throw new Error("Gateway exited before listening");
      }
      return gateway
        .output()
        .includes(`front door listens on 127.0.0.1:${door}`)
        ? true
        : undefined;
    },
    60_000,
    500
  );
  return gateway;
};

const comparePersonal = (
  run: Run,
  first: Awaited<ReturnType<typeof capture>>,
  second: Awaited<ReturnType<typeof capture>>
) => {
  for (const request of REQUESTS) {
    const before = first[request.name];
    const after = second[request.name];
    run.check(
      `personal ${request.name}: status, stable headers and body bytes are identical`,
      before !== undefined &&
        after !== undefined &&
        before.status === after.status &&
        before.headers === after.headers &&
        before.body.equals(after.body),
      {
        beforeStatus: before?.status,
        afterStatus: after?.status,
        beforeBytes: before?.body.length,
        afterBytes: after?.body.length,
      }
    );
  }
  run.check(
    "personal chat answered 200 through the real proxy",
    first.chat?.status === 200 && first.chat.body.includes('"content":"ok"')
  );
  run.check(
    "personal model list answered 200",
    first.models?.status === 200 &&
      first.models.body.includes('"id":"proof-model"')
  );
  run.check(
    "personal stream answered 200",
    first["chat-stream"]?.status === 200 &&
      first["chat-stream"].body.includes('"content":"ok"') &&
      first["chat-stream"].body
        .toString("utf-8")
        .trimEnd()
        .endsWith("data: [DONE]")
  );
  run.check(
    "anonymous model request is refused",
    first["no-key"]?.status === 401
  );
  run.check(
    "unlisted model refused",
    first["unknown-model"]?.status === 400 &&
      first["unknown-model"].body.includes("model_not_found")
  );
};
export const personalDrill = async (run: Run) => {
  const server = process.env.CLI_PROXY_BIN;
  if (server === undefined || !existsSync(server)) {
    run.check(
      "CLIProxyAPI v8.1.29 binary present at CLI_PROXY_BIN",
      false,
      "CLI_PROXY_BIN is unset or the binary is missing"
    );
    return { blocked: "CLI_PROXY_BIN is unset or the binary is missing" };
  }
  const accountKey = `acct-${Date.now()}`;
  const personalKey = keyFrom(run.canaries.secret, "d3");
  if (!run.engine.ports) {
    throw new Error("Missing personal engine configuration");
  }
  const { proxyPort, door } = run.engine.ports;
  const up = await upstream(accountKey);
  // Its config holds the personal key (a canary), so it sits beside the scanned folder.
  const proxyDir = `${run.runDir}.inputs/cliproxy`;
  const proxyBlockPort = await freePort([]);
  const blockedProxy = `http://127.0.0.1:${proxyBlockPort}`;
  let proxy: ReturnType<typeof spawn> | undefined;
  let proxyClosed: Promise<readonly unknown[]> | undefined;
  try {
    mkdirSync(path.join(proxyDir, "auth"), { recursive: true, mode: 0o700 });
    writeFileSync(
      path.join(proxyDir, "config.yaml"),
      JSON.stringify({
        "config-version": 8,
        access: { "api-keys": [personalKey] },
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
        oauth: { "auth-dir": path.join(proxyDir, "auth") },
        "api-keys": {
          "openai-compatibility": [
            {
              name: "synthetic",
              "base-url": `http://127.0.0.1:${up.port}/v1`,
              keys: [{ "api-key": accountKey }],
              models: [{ name: "proof-model", alias: "proof-model" }],
            },
          ],
        },
      }),
      { mode: 0o600 }
    );
    const fd = openSync(path.join(run.runDir, "cliproxy.log"), "a", 0o600);
    try {
      proxy = spawn(
        server,
        ["--local-model", "--config", path.join(proxyDir, "config.yaml")],
        {
          cwd: proxyDir,
          env: {
            PATH: process.env.PATH,
            HOME: proxyDir,
            HTTP_PROXY: blockedProxy,
            HTTPS_PROXY: blockedProxy,
            ALL_PROXY: blockedProxy,
            NO_PROXY: "localhost,127.0.0.1,::1",
            no_proxy: "localhost,127.0.0.1,::1",
          },
          stdio: ["ignore", fd, fd],
        }
      );
    } finally {
      closeSync(fd);
    }
    proxyClosed = once(proxy, "close");
    await once(proxy, "spawn");
    run.log(`cliproxy pid ${proxy.pid} on ${proxyPort}`);
    const origin = `http://127.0.0.1:${proxyPort}`;
    await until(
      "cliproxy listening",
      async () =>
        (await fetch(`${origin}/v1/models`, {
          headers: { authorization: `Bearer ${personalKey}` },
        })
          .then((r) => r.status)
          .catch(() => 0)) > 0
          ? true
          : undefined,
      60_000,
      500
    );

    const gatewayData = path.join(run.runDir, "gateway-data");
    mkdirSync(gatewayData, { mode: 0o700 });
    const gatewayEnv = gatewayEnvironment(run.engine.url, gatewayData, origin);
    const teamSettings = Object.keys(gatewayEnv).filter(
      (name) => name === "GATEWAY_MODE" || name.startsWith("POOL_")
    );
    run.check(
      "ordinary Gateway process has no team settings",
      teamSettings.length === 0,
      teamSettings
    );
    const base = `http://127.0.0.1:${door}/v1`;
    const g1 = await startGateway(run, "1", door, gatewayEnv);
    const first = await capture(
      base,
      personalKey,
      path.join(run.runDir, "personal", "start-1-no-pools")
    );
    await g1.stop();
    const pools = await run.launch("a");
    await run.ready(pools);
    const g2 = await startGateway(run, "2", door, gatewayEnv);
    const second = await capture(
      base,
      personalKey,
      path.join(run.runDir, "personal", "start-2-pools-ready")
    );
    await g2.stop();
    comparePersonal(run, first, second);
    await checkTeamAbsence(run, REQUESTS.length * 2);
  } finally {
    if (proxy !== undefined && proxyClosed !== undefined) {
      await stopProxy(proxy, proxyClosed);
    }
    await up.close();
    rmSync(proxyDir, { force: true, recursive: true });
  }
  return {
    cliproxy:
      "CLI_PROXY_BIN, synthetic upstream, non-loopback proxy set to unused local port",
    gatewayStarts: 2,
  };
};
