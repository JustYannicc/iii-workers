import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { beforeAll, test } from "vitest";

const exercise = async (connected: boolean) => {
  let queries = 0;
  const task = realpathSync(mkdtempSync(path.join(tmpdir(), "sampling-")));
  const server = createServer((socket) => {
    socket.once("data", () => {
      if (connected) {
        // Authenticate, then withhold the reply to the generation check.
        socket.write(
          Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73])
        );
        socket.once("data", () => {
          queries += 1;
        });
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    chmodSync(task, 0o700);
    const { port } = Schema.decodeUnknownSync(
      Schema.Struct({ port: Schema.Int })
    )(server.address());
    const write = (file: string, value: string) => {
      writeFileSync(path.join(task, file), value, { mode: 0o600 });
    };
    write("ready", "1");
    write("owner", "fixture");
    write("watch.dsn", `postgres://planted@127.0.0.1:${port}/postgres`);
    write(
      "task.json",
      JSON.stringify({
        services: {
          pools: { environment: { POOL_NAME: "fixture" } },
          proxy: { environment: {} },
        },
      })
    );
    const child = spawn(
      process.execPath,
      [path.join(import.meta.dirname, "../src/setup/sampling-status.ts"), task],
      { env: {}, timeout: 10_000 }
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf-8").on("data", (text: string) => {
      stdout += text;
    });
    child.stderr.setEncoding("utf-8").on("data", (text: string) => {
      stderr += text;
    });
    await once(child, "close");
    return { status: child.exitCode, stdout, stderr, queries };
  } finally {
    server.close();
    rmSync(task, { recursive: true, force: true });
  }
};
const results = new Map<boolean, Awaited<ReturnType<typeof exercise>>>();
beforeAll(async () => {
  await Promise.all(
    [true, false].map(async (connected) => {
      results.set(connected, await exercise(connected));
    })
  );
});
test.each([true, false])(
  "sampling status names the stalled step and exits without driver details (connected %s)",
  (connected) => {
    const step = connected
      ? "checking the live generation"
      : "connecting to Watch";
    assert.deepEqual(results.get(connected), {
      status: 1,
      stdout: "",
      stderr: `Sampling status timed out while ${step}.\n`,
      queries: connected ? 1 : 0,
    });
  }
);
