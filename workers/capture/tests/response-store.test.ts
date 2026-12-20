import assert from "node:assert/strict";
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

import { ConfigProvider, Effect, Layer } from "effect";
import { onTestFinished, test } from "vitest";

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
