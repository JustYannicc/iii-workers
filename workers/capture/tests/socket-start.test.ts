import assert from "node:assert/strict";
import { lstat, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Exit, Layer, Scope } from "effect";
import { onTestFinished, test } from "vitest";

import { deviceListener } from "../src/listener.ts";
import { listenerPlace } from "../src/place.ts";
import { refusalOf } from "./socket-refusal.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";
import { exchange } from "./wire-client.ts";
import {
  answered,
  get,
  json,
  refused,
  ID,
  note,
  putWav,
  receipt,
  wavOf,
} from "./wire-fixtures.ts";
import { LOGIN } from "./wire-harness.ts";

const placeOf = (env: NodeJS.ProcessEnv) =>
  Effect.runSync(Effect.exit(listenerPlace(env)));

const value = (env: NodeJS.ProcessEnv) => {
  const exit = placeOf(env);
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("the environment chooses the socket over the port, and nothing without a login", () => {
  assert.equal(value({ CAPTURE_PORT: "18467" }), undefined);
  assert.equal(
    value({
      CAPTURE_ALLOWED_LOGIN: "  ",
      CAPTURE_PORT: "18467",
      CAPTURE_SOCKET: "/s.sock",
    }),
    undefined
  );
  assert.deepEqual(
    value({ CAPTURE_ALLOWED_LOGIN: LOGIN, CAPTURE_PORT: "18467" }),
    { kind: "tcp", login: LOGIN, port: 18_467 }
  );
  assert.deepEqual(
    value({
      CAPTURE_ALLOWED_LOGIN: LOGIN,
      CAPTURE_PORT: "18467",
      CAPTURE_SOCKET: "/run/capture/devices.sock",
    }),
    {
      kind: "socket",
      login: LOGIN,
      mode: 0o600,
      socket: "/run/capture/devices.sock",
    }
  );
  for (const [given, mode] of [
    ["660", 0o660],
    ["0640", 0o640],
  ] as const) {
    assert.deepEqual(
      value({
        CAPTURE_ALLOWED_LOGIN: LOGIN,
        CAPTURE_SOCKET: "/s.sock",
        CAPTURE_SOCKET_MODE: given,
      }),
      { kind: "socket", login: LOGIN, mode, socket: "/s.sock" }
    );
  }
});

test("a wrong listener environment is a typed failure at start", () => {
  const wrong: readonly NodeJS.ProcessEnv[] = [
    { CAPTURE_ALLOWED_LOGIN: LOGIN, CAPTURE_PORT: "0" },
    { CAPTURE_ALLOWED_LOGIN: LOGIN },
    { CAPTURE_ALLOWED_LOGIN: LOGIN, CAPTURE_SOCKET: "relative.sock" },
    { CAPTURE_ALLOWED_LOGIN: LOGIN, CAPTURE_SOCKET: "/a/../d.sock" },
    { CAPTURE_ALLOWED_LOGIN: LOGIN, CAPTURE_SOCKET: "/a/socket/" },
    { CAPTURE_ALLOWED_LOGIN: LOGIN, CAPTURE_SOCKET: `/${"é".repeat(55)}` },
    ...["6OO", "6x", "60", "99", "1777", "07777", "-600", "6 00"].map(
      (mode) => ({
        CAPTURE_ALLOWED_LOGIN: LOGIN,
        CAPTURE_SOCKET: "/s.sock",
        CAPTURE_SOCKET_MODE: mode,
      })
    ),
  ];
  for (const env of wrong) {
    assert.deepEqual(
      refusalOf(placeOf(env)),
      { reason: "misconfigured", tag: "ListenerFailed" },
      JSON.stringify(env)
    );
  }
});

test("the device listener starts on the configured socket without a TCP port", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "cs-"));
  const socket = path.join(folder, "d.sock");
  onTestFinished(async () => {
    await rm(folder, { recursive: true, force: true });
  });
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const scope = Effect.runSync(Scope.make());
  const stop = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
  onTestFinished(stop);
  process.env.CAPTURE_ALLOWED_LOGIN = LOGIN;
  process.env.CAPTURE_SOCKET = socket;
  process.env.CAPTURE_PORT = "";
  process.env.CAPTURE_SOCKET_MODE = "";
  await Effect.runPromise(
    Layer.buildWithScope(deviceListener.pipe(Layer.provide(world.layer)), scope)
  );
  const info = await lstat(socket);
  assert.ok(info.isSocket());
  assert.equal(info.mode % 0o1000, 0o600);
  assert.equal(
    await exchange(socket, get("/v1/recent")),
    answered(200, json([]))
  );
  assert.equal(await exchange(socket, get("/v1/recent", [])), refused(403));
  const wav = wavOf(800);
  const item = note({ audio: "wav", text: "Testing" });
  const put = putWav("x-flint-item", item, wav);
  assert.equal(await exchange(socket, put), answered(201, receipt(ID)));
  assert.equal(await exchange(socket, put), answered(200, receipt(ID)));
  assert.equal(
    await exchange(socket, get(`/v1/items/${ID}/audio`)),
    answered(200, wav, "audio/wav")
  );
  assert.equal(
    await exchange(socket, get(`/v1/items/${ID}`)),
    answered(200, json({ ...item, title: item.text, seconds: 0.05 }))
  );
  assert.equal(
    await exchange(socket, get("/v1/previews")),
    answered(200, json([{ ...item, title: item.text, truncated: false }]))
  );
  await stop();
  assert.deepEqual(await readdir(folder), []);
});
