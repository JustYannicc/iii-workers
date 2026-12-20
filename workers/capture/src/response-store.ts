import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";

import { Config, Data, Effect, Layer } from "effect";

export const responseDirectory = Effect.gen(function* responseDirectory() {
  const configured = yield* Config.String("CAPTURE_DATA_DIR").pipe(
    Config.withDefault("")
  );
  return path.resolve(
    configured.trim() === "" ? "data/capture" : configured.trim()
  );
});

class CaptureDirectoryError extends Data.TaggedError("CaptureDirectoryError") {
  override readonly message =
    "Capture needs a writable directory owned by the worker with mode 0700. Check CAPTURE_DATA_DIR (default data/capture).";
}

// Use the same private, unlinked file at startup and for each response. Never
// change an existing folder's permissions or fall back to another filesystem.
export const openResponseFile = async (directory: string) => {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (
    !info.isDirectory() ||
    info.uid !== process.geteuid?.() ||
    info.mode % 4096 !== 0o700
  ) {
    throw new CaptureDirectoryError();
  }
  const name = path.join(directory, `response-${randomUUID()}`);
  const file = await open(name, "wx+", 0o600);
  try {
    await unlink(name);
    await file.chmod(0o600);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
};

export const checkResponseStore = (directory: string) =>
  Effect.tryPromise({
    try: async () => {
      const file = await openResponseFile(directory);
      try {
        await file.writeFile("ok");
      } finally {
        await file.close();
      }
    },
    catch: () => new CaptureDirectoryError(),
  });

// Only the device endpoints use disk. Check before connecting to the engine.
export const responseStore = Layer.effectDiscard(
  Effect.gen(function* validateDeviceStorage() {
    const login = yield* Config.String("CAPTURE_ALLOWED_LOGIN").pipe(
      Config.withDefault("")
    );
    if (login.trim() !== "") {
      yield* checkResponseStore(yield* responseDirectory);
    }
  })
);
