import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

import { Schema } from "effect";

import { localEngineEnvironment } from "../../../scripts/engine-start.ts";
import {
  markerPath,
  readMarker,
  readText,
  repoRoot,
} from "../../../scripts/scratch-engine.ts";

const root = repoRoot;
const gatewayRoot = path.join(root, "workers", "gateway");
const RESERVED_PORTS = new Set([49_134, 49_999]);
const EVENT_INTERVAL_MS = 100;
const CONDITION_TIMEOUT_MS = 30_000;
const ENGINE_TIMEOUT_MS = 240_000;

const CallPayload = Schema.Record(Schema.String, Schema.Unknown);
const WorkerList = Schema.Struct({
  workers: Schema.Array(
    Schema.Struct({
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  ),
});
const GatewayStatus = Schema.Struct({
  accounts: Schema.Unknown,
  instance: Schema.String,
  routingStrategy: Schema.String,
  usageStatistics: Schema.Boolean,
});
const StreamDatum = Schema.Struct({ n: Schema.Int });
const ModelList = Schema.Struct({ data: Schema.Array(Schema.Unknown) });
const PortAddress = Schema.Struct({ port: Schema.Int });
const SecretsVaultHeader = Schema.Struct({ vault_id: Schema.String });

interface StreamEvent {
  readonly at: number;
  readonly n: number;
}

const streamChanges = new EventTarget();
const requestChanges = new EventTarget();

const textOf = (error: Error) => error.message;

const tail = (value: string) => value.trim().split("\n").slice(-24).join("\n");

const scratchSecretsKey = () => {
  if (process.env.III_SECRETS_KEY !== undefined) {
    return process.env.III_SECRETS_KEY;
  }
  const text = readText(
    path.join(root, ".iii", "engine", "data", "secrets", "vault.json")
  );
  if (text === undefined) {
    return;
  }
  const { vault_id } = Schema.decodeUnknownSync(SecretsVaultHeader)(
    JSON.parse(text)
  );
  const config = process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config");
  // Keep the scratch secrets worker on the same key after each engine restart; never log the key.
  return readText(
    path.join(config, "iii", "secrets", `${vault_id}.key`)
  )?.trim();
};

const run = async (
  command: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs: number;
  }
) => {
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf-8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding("utf-8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  let code: number | null | undefined;
  try {
    await once(child, "close", {
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    code = child.exitCode;
  } catch (error) {
    child.kill("SIGTERM");
    await once(child, "close").catch(() => null);
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(
        `${command} exceeded its ${options.timeoutMs} ms limit.`,
        {
          cause: error,
        }
      );
    }
    throw error instanceof Error
      ? error
      : new Error(String(error), { cause: error });
  }
  if (code !== 0) {
    const detail = tail(`${stdout}\n${stderr}`);
    throw new Error(
      `${command} ${args.join(" ")} exited ${String(code)}${detail === "" ? "" : `:\n${detail}`}`
    );
  }
  return stdout;
};

const waitUntil = async <A>(
  what: string,
  check: () => Promise<A | undefined | false>,
  withinMs = CONDITION_TIMEOUT_MS
): Promise<A> => {
  const deadline = performance.now() + withinMs;
  let pauseMs = 5;
  let lastError: unknown;
  while (performance.now() < deadline) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- check each live condition before waiting again
      const found = await check();
      if (found !== undefined && found !== false) {
        return found;
      }
    } catch (error) {
      lastError = error;
    }
    // oxlint-disable-next-line no-await-in-loop -- recheck readiness with bounded backoff
    await sleep(pauseMs);
    pauseMs = Math.min(pauseMs * 2, 100);
  }
  const detail =
    lastError === undefined
      ? ""
      : ` Last result: ${lastError instanceof Error ? textOf(lastError) : (JSON.stringify(lastError) ?? "unknown error")}`;
  throw new Error(`Timed out waiting for ${what}.${detail}`);
};

const waitForSignal = async (
  what: string,
  ready: () => boolean,
  target = streamChanges
) => {
  const deadline = performance.now() + CONDITION_TIMEOUT_MS;
  while (!ready()) {
    const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
    try {
      // oxlint-disable-next-line no-await-in-loop -- wait for an event, then check the condition
      await once(target, "change", { signal: AbortSignal.timeout(remaining) });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(`Timed out waiting for ${what}.`, { cause: error });
      }
      throw error instanceof Error
        ? error
        : new Error(String(error), { cause: error });
    }
  }
};

const closeServer = async (server: Server) => {
  if (!server.listening) {
    return;
  }
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
};

const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = Schema.decodeUnknownSync(PortAddress)(server.address());
  if (RESERVED_PORTS.has(address.port)) {
    await closeServer(server);
    return await listen(server);
  }
  return address.port;
};

const freePort = async () => {
  const server = createServer();
  const port = await listen(server);
  await closeServer(server);
  return port;
};

const stopChild = async (child: ChildProcess | undefined) => {
  if (child === undefined || child.exitCode !== null || child.killed) {
    return;
  }
  const closed = once(child, "close", { signal: AbortSignal.timeout(5000) });
  child.kill("SIGTERM");
  try {
    await closed;
  } catch {
    child.kill("SIGKILL");
    await once(child, "close").catch(() => null);
  }
};

// oxlint-disable-next-line complexity -- one integration proof owns setup, assertions, and cleanup
const runProof = async () => {
  const existing = await run("pnpm", ["engine", "status"], {
    cwd: root,
    timeoutMs: 15_000,
  });
  assert.equal(
    existing.includes("Already running:"),
    false,
    "Stop this worktree's scratch engine before running the proof."
  );

  const dataDir = await mkdtemp(path.join(tmpdir(), "gateway-restart-proof-"));
  const secretName = `GATEWAY_RESTART_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
  const secretValue = randomBytes(32).toString("hex");
  let secretsMasterKey = scratchSecretsKey();
  const historyIdKey = randomBytes(32).toString("hex");
  let engineStarted = false;
  let secretSaved = false;
  let configSaved = false;
  let gateway: ChildProcess | undefined;
  let gatewayEnv: NodeJS.ProcessEnv | undefined;
  let gatewayOutput = "";
  let upstream: Server | undefined;
  let streamResponse: ServerResponse | undefined;
  let streamTimer: ReturnType<typeof setInterval> | undefined;
  let streamNumber = 0;
  let finishStream: (() => void) | undefined;
  let gatewayUrl = "";
  let marker = readMarker(root);
  let restartedAt = 0;
  let streamFinished = false;
  let success: string | undefined;
  let failure: unknown;

  const engineEnvironment = () => {
    const env = { ...process.env };
    if (secretsMasterKey !== undefined) {
      env.III_SECRETS_KEY = secretsMasterKey;
    }
    return localEngineEnvironment(env);
  };

  const startEngine = async () => {
    await run("pnpm", ["engine"], {
      cwd: root,
      env: engineEnvironment(),
      timeoutMs: ENGINE_TIMEOUT_MS,
    });
    marker = readMarker(root);
    assert.ok(
      marker !== undefined,
      "the scratch engine marker was not written"
    );
  };

  const launchGateway = () => {
    assert.ok(gatewayEnv !== undefined);
    const child = spawn(
      process.execPath,
      [
        "--import",
        path.join(root, "scripts", "engine-check.ts"),
        "--env-file-if-exists=../../.env",
        "src/index.ts",
      ],
      { cwd: gatewayRoot, env: gatewayEnv, stdio: ["ignore", "pipe", "pipe"] }
    );
    child.stdout?.setEncoding("utf-8").on("data", (chunk: string) => {
      gatewayOutput += chunk;
    });
    child.stderr?.setEncoding("utf-8").on("data", (chunk: string) => {
      gatewayOutput += chunk;
    });
    return child;
  };

  const call = async (
    functionId: string,
    payload: typeof CallPayload.Type
  ): Promise<string> => {
    assert.ok(marker !== undefined);
    const input = Schema.decodeUnknownSync(CallPayload)(payload);
    const output = await run(
      process.execPath,
      [
        "--env-file-if-exists=.env",
        "scripts/call.ts",
        functionId,
        JSON.stringify(input),
      ],
      {
        cwd: root,
        env: { ...process.env, III_URL: marker.url },
        timeoutMs: 20_000,
      }
    );
    return output;
  };

  const listWorkers = async () =>
    Schema.decodeUnknownSync(WorkerList)(
      JSON.parse(await call("engine::workers::list", {}))
    );

  const waitForWorker = async (name: string) =>
    await waitUntil(`${name} to connect`, async () => {
      const listing = await listWorkers();
      return listing.workers.some((row) => row.name === name)
        ? listing
        : undefined;
    });

  try {
    engineStarted = true;
    await startEngine();
    const initialMarker = marker;
    assert.ok(initialMarker !== undefined);

    upstream = createServer(
      (request: IncomingMessage, response: ServerResponse) => {
        const route = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
        response.setHeader("x-cpa-version", "v8.1.0");
        response.setHeader("x-cpa-build-date", "2026-01-01T00:00:00Z");
        response.setHeader("x-cpa-commit", "restart-proof");
        if (route === "/v0/management/auth-files") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ files: [] }));
          return;
        }
        if (route === "/v0/management/usage-statistics-enabled") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ "usage-statistics-enabled": true }));
          return;
        }
        if (route === "/v0/management/routing/strategy") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ strategy: "round-robin" }));
          return;
        }
        if (route === "/v1/models") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ data: [] }));
          return;
        }
        if (route !== "/v1/chat/completions") {
          response.writeHead(404).end();
          return;
        }

        response.writeHead(200, {
          "cache-control": "no-cache",
          "content-type": "text/event-stream; charset=utf-8",
        });
        streamResponse = response;
        const send = () => {
          if (response.destroyed || streamFinished) {
            return;
          }
          response.write(`data: ${JSON.stringify({ n: streamNumber })}\n\n`);
          streamNumber += 1;
          streamChanges.dispatchEvent(new Event("change"));
        };
        send();
        streamTimer = setInterval(send, EVENT_INTERVAL_MS);
        finishStream = () => {
          if (streamFinished) {
            return;
          }
          streamFinished = true;
          if (streamTimer !== undefined) {
            clearInterval(streamTimer);
          }
          if (!response.destroyed) {
            response.end("data: [DONE]\n\n");
          }
        };
        response.once("close", () => {
          if (!streamFinished) {
            streamFinished = true;
            if (streamTimer !== undefined) {
              clearInterval(streamTimer);
            }
          }
        });
        requestChanges.dispatchEvent(new Event("change"));
      }
    );
    const upstreamPort = await listen(upstream);
    const origin = `http://127.0.0.1:${upstreamPort}`;
    const doorPort = await freePort();
    gatewayUrl = initialMarker.url;
    gatewayEnv = {
      ...process.env,
      GATEWAY_DATA_DIR: dataDir,
      GATEWAY_HISTORY_ID_KEY: historyIdKey,
      GATEWAY_INSTANCES: JSON.stringify({
        main: {
          management: { origin, secrets: [secretName] },
          trafficOrigin: origin,
        },
      }),
      III_URL: gatewayUrl,
    };
    delete gatewayEnv.III_ALLOW_SHARED_ENGINE;
    gateway = launchGateway();

    await waitForWorker("gateway");
    await call("secrets::set", {
      consumers: ["gateway"],
      name: secretName,
      value: secretValue,
    });
    secretSaved = true;
    secretsMasterKey ??= scratchSecretsKey();
    const settings = {
      instances: [
        {
          labels: {},
          managementKey: `secret://${secretName}`,
          name: "main",
          url: origin,
        },
      ],
      listen: `127.0.0.1:${doorPort}`,
    };
    await waitUntil("gateway settings to be available", async () => {
      await call("configuration::set", { id: "gateway", value: settings });
      return true;
    });
    configSaved = true;

    const frontDoor = `http://127.0.0.1:${doorPort}`;
    await waitUntil("the front door to accept a model request", async () => {
      try {
        const response = await fetch(`${frontDoor}/v1/models`);
        const answer = Schema.decodeUnknownSync(ModelList)(
          await response.json()
        );
        if (response.ok && answer.data.length === 0) {
          return true;
        }
        return false;
      } catch {
        return false;
      }
    });
    const initialStatus = Schema.decodeUnknownSync(GatewayStatus)(
      JSON.parse(await call("gateway::status", {}))
    );
    assert.equal(initialStatus.instance, "main");
    assert.equal(initialStatus.routingStrategy, "round-robin");
    assert.equal(initialStatus.usageStatistics, true);

    const events: StreamEvent[] = [];
    const readStream = async () => {
      const response = await fetch(`${frontDoor}/v1/chat/completions`, {
        body: JSON.stringify({ model: "restart-proof", stream: true }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      assert.equal(response.status, 200);
      assert.ok(response.body !== null);
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let buffer = "";
      let doneEvent = false;
      while (true) {
        // oxlint-disable-next-line no-await-in-loop -- consume each next stream chunk in order
        const part = await reader.read();
        if (part.value !== undefined) {
          const bytes = Schema.decodeUnknownSync(Schema.Uint8Array)(part.value);
          buffer += decoder.decode(bytes, { stream: !part.done });
        }
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice("data:".length).trim())
            .join("\n");
          if (data === "[DONE]") {
            doneEvent = true;
            break;
          }
          if (data !== "") {
            const value = Schema.decodeUnknownSync(StreamDatum)(
              JSON.parse(data)
            );
            events.push({ at: performance.now(), n: value.n });
            streamChanges.dispatchEvent(new Event("change"));
          }
          boundary = buffer.indexOf("\n\n");
        }
        if (doneEvent || part.done) {
          break;
        }
      }
      return doneEvent;
    };

    const stream = (async (): Promise<
      { readonly done: boolean } | { readonly error: string }
    > => {
      try {
        return { done: await readStream() };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })();
    await waitForSignal(
      "the streamed request to reach the upstream stand-in",
      () => streamResponse !== undefined,
      requestChanges
    );
    await waitForSignal(
      "the stream to deliver its initial events",
      () => events.length >= 4
    );

    const beforeStop = events.length;
    const markerBeforeRestart = marker;
    assert.ok(markerBeforeRestart !== undefined);
    await run("pnpm", ["engine", "stop"], {
      cwd: root,
      env: engineEnvironment(),
      timeoutMs: ENGINE_TIMEOUT_MS,
    });
    const stoppedAt = performance.now();
    await waitForSignal(
      "events to keep flowing while the engine is down",
      () => events.length >= beforeStop + 3
    );

    // Stop removes the engine marker. Restoring it lets `pnpm engine` reuse this free port so the
    // still-running gateway reconnects to the same address.
    await writeFile(
      markerPath(root),
      `${JSON.stringify(markerBeforeRestart, null, 2)}\n`
    );
    await startEngine();
    const restartedMarker = marker;
    assert.ok(restartedMarker !== undefined);
    assert.equal(restartedMarker.url, gatewayUrl);
    restartedAt = performance.now();
    const afterRestart = await waitUntil(
      "gateway::status to answer after restart",
      async () => {
        try {
          const value = Schema.decodeUnknownSync(GatewayStatus)(
            JSON.parse(await call("gateway::status", {}))
          );
          return value.instance === "main" ? value : undefined;
        } catch {
          return false;
        }
      }
    );
    assert.equal(afterRestart.routingStrategy, "round-robin");
    assert.equal(afterRestart.usageStatistics, true);

    const listing = await waitUntil(
      "exactly one gateway worker to be connected",
      async () => {
        const value = await listWorkers();
        return value.workers.filter((row) => row.name === "gateway").length ===
          1
          ? value
          : undefined;
      }
    );
    assert.equal(
      listing.workers.filter((row) => row.name === "gateway").length,
      1
    );
    await waitForSignal("the stream to deliver an event after restart", () =>
      events.some((event) => event.at >= restartedAt)
    );

    assert.ok(events.some((event) => event.at < stoppedAt));
    assert.ok(
      events.some((event) => event.at >= stoppedAt && event.at < restartedAt)
    );
    assert.ok(events.some((event) => event.at >= restartedAt));
    finishStream?.();
    const streamResult = await stream;
    if ("error" in streamResult) {
      throw new Error(`The stream reader failed: ${streamResult.error}`);
    }
    assert.equal(
      streamResult.done,
      true,
      "the stream ended with its completion event"
    );
    assert.equal(events.length, streamNumber);
    assert.deepEqual(
      events.map(({ n }) => n),
      Array.from({ length: streamNumber }, (_, n) => n)
    );
    assert.ok(events.length > 10, "the stream should span the restart");
    success = `PASS: relayed ${events.length} ordered stream events across an engine restart; gateway::status answered and one gateway worker re-registered.`;
  } catch (error) {
    failure = error;
  }

  const cleanupErrors: string[] = [];
  finishStream?.();
  if (engineStarted) {
    try {
      const state = await run("pnpm", ["engine", "status"], {
        cwd: root,
        env: engineEnvironment(),
        timeoutMs: 15_000,
      });
      if (!state.includes("Already running:")) {
        await startEngine();
      }
    } catch (error) {
      cleanupErrors.push(
        `could not make the scratch engine available: ${error instanceof Error ? textOf(error) : String(error)}`
      );
    }
    if (marker !== undefined && configSaved) {
      try {
        await stopChild(gateway);
        gateway = undefined;
        gateway = launchGateway();
        await waitForWorker("gateway");
        await waitUntil("gateway settings schema to re-register", async () => {
          try {
            await call("configuration::set", {
              id: "gateway",
              value: { instances: [], listen: "" },
            });
            return true;
          } catch {
            return false;
          }
        });
      } catch (error) {
        cleanupErrors.push(
          `could not clear gateway settings: ${error instanceof Error ? textOf(error) : String(error)}`
        );
      }
    }
    if (marker !== undefined && secretSaved) {
      try {
        await call("secrets::delete", { name: secretName });
      } catch (error) {
        cleanupErrors.push(
          `could not delete the test secret: ${error instanceof Error ? textOf(error) : String(error)}`
        );
      }
    }
  }
  await stopChild(gateway);
  if (engineStarted) {
    try {
      await run("pnpm", ["engine", "stop"], {
        cwd: root,
        env: engineEnvironment(),
        timeoutMs: ENGINE_TIMEOUT_MS,
      });
    } catch (error) {
      cleanupErrors.push(
        `could not stop the scratch engine: ${error instanceof Error ? textOf(error) : String(error)}`
      );
    }
  }
  if (upstream !== undefined) {
    try {
      await closeServer(upstream);
    } catch (error) {
      cleanupErrors.push(
        `could not close the upstream stand-in: ${error instanceof Error ? textOf(error) : String(error)}`
      );
    }
  }
  if (streamResponse !== undefined && !streamResponse.destroyed) {
    streamResponse.destroy();
  }
  if (streamTimer !== undefined) {
    clearInterval(streamTimer);
  }
  await rm(dataDir, { force: true, recursive: true });

  if (failure !== undefined) {
    const detail = gatewayOutput.trim();
    const output = detail === "" ? "" : `\nGateway output:\n${tail(detail)}`;
    const cleanup =
      cleanupErrors.length === 0
        ? ""
        : `\nCleanup: ${cleanupErrors.join("\n")}`;
    const reason =
      failure instanceof Error
        ? textOf(failure)
        : (JSON.stringify(failure) ?? "unknown failure");
    throw new Error(`${reason}${output}${cleanup}`, { cause: failure });
  }
  if (cleanupErrors.length > 0) {
    throw new Error(cleanupErrors.join("\n"));
  }
  if (success !== undefined) {
    console.log(success);
  }
};

try {
  await runProof();
} catch (error) {
  console.error(
    `FAIL: ${error instanceof Error ? textOf(error) : String(error)}`
  );
  process.exitCode = 1;
}
