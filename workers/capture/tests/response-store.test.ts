import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ConfigProvider, Effect, Layer } from "effect";
import { beforeAll, onTestFinished, test } from "vitest";

import {
  checkResponseStore,
  openResponseFile,
  responseDirectory,
  responseStore,
} from "../src/response-store.ts";

const fixture = async () => {
  const root = await mkdtemp(path.resolve("capture-test-"));
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return path.join(root, "capture");
};

test("startup creates the private directory and leaves no response files behind", async () => {
  const directory = await fixture();
  await Effect.runPromise(checkResponseStore(directory));
  const info = await lstat(directory);
  assert.equal(info.mode % 4096, 0o700);
  assert.equal(info.uid, process.geteuid?.());
  const file = await openResponseFile(directory);
  try {
    const stat = await file.stat();
    assert.equal(stat.mode % 4096, 0o600);
    assert.equal(stat.nlink, 0);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await file.close();
  }
});

test.each([0o500, 0o755])(
  "startup refuses an unsuitable folder with mode %i without changing it",
  async (mode) => {
    const directory = await fixture();
    await mkdir(directory);
    await chmod(directory, mode);
    await assert.rejects(
      Effect.runPromise(checkResponseStore(directory)),
      /CAPTURE_DATA_DIR/u
    );
    const info = await lstat(directory);
    assert.equal(info.mode % 4096, mode);
  }
);

test("neither a regular file nor a symlink can redirect the response store", async () => {
  const directory = await fixture();
  await writeFile(directory, "occupied");
  await assert.rejects(
    Effect.runPromise(checkResponseStore(directory)),
    /CAPTURE_DATA_DIR/u
  );
  const alias = `${directory}-link`;
  await symlink(path.dirname(directory), alias);
  await assert.rejects(
    Effect.runPromise(checkResponseStore(alias)),
    /CAPTURE_DATA_DIR/u
  );
});

test("the device startup check uses the configured worker folder and never system temp", async () => {
  const directory = await fixture();
  const config = ConfigProvider.layer(
    ConfigProvider.fromEnv({
      env: {
        CAPTURE_DATA_DIR: directory,
        CAPTURE_ALLOWED_LOGIN: "login.example",
      },
    })
  );
  await Effect.runPromise(
    Effect.scoped(Layer.build(responseStore.pipe(Layer.provide(config))))
  );
  const info = await lstat(directory);
  assert.equal(info.mode % 4096, 0o700);
  assert.deepEqual(await readdir(directory), []);
  const defaults = ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }));
  const resolved = await Effect.runPromise(
    responseDirectory.pipe(Effect.provide(defaults))
  );
  assert.equal(resolved, path.resolve("data/capture"));
});

let startupExit: number | null = null;
let startupMessage = "";

beforeAll(async () => {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    {
      env: {
        CAPTURE_ALLOWED_LOGIN: "login.example",
        CAPTURE_DATA_DIR: import.meta.filename,
        CAPTURE_PORT: "invalid",
        III_URL: "ws://127.0.0.1:1",
      },
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 12_000,
    }
  );
  child.stderr.setEncoding("utf-8");
  child.stderr.on("data", (chunk: string) => {
    startupMessage += chunk;
  });
  await once(child, "close");
  startupExit = child.exitCode;
});

test("the worker entry point rejects bad device storage before starting the engine", () => {
  assert.equal(startupExit, 1);
  assert.match(
    startupMessage.trim(),
    /^CaptureDirectoryError: .*CAPTURE_DATA_DIR.*$/u
  );
});
