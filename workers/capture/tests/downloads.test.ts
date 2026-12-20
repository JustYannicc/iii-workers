import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, get } from "node:http";
import type { IncomingMessage } from "node:http";

import { ConfigProvider, Effect, Exit, Layer, Predicate, Scope } from "effect";
import { onTestFinished, test } from "vitest";

import { makeListener } from "../src/listener.ts";
import { refOf } from "../src/store-objects.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const login = "device.example";
const headers = { "tailscale-user-login": login };
const id = "30000000-0000-4000-8000-000000000001";
const second = "30000000-0000-4000-8000-000000000002";
const mib = 1024 * 1024;
const audio = `items/${id}/audio`;

const setup = async (env: Record<string, string>, storageUrl?: string) => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storageUrl ?? storage.base, storage.objects);
  const scope = Effect.runSync(Scope.make());
  const live = await Effect.runPromise(
    Layer.buildWithScope(
      Layer.merge(
        world.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
      ),
      scope
    )
  );
  const server = await Effect.runPromise(
    makeListener(login).pipe(Effect.provide(live))
  );
  const readers: IncomingMessage[] = [];
  onTestFinished(async () => {
    for (const response of readers) {
      response.destroy();
    }
    server.close();
    server.closeAllConnections();
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const base = `http://127.0.0.1:${address.port}/v1/`;
  const pause = async (path: string) => {
    const started = Promise.withResolvers<IncomingMessage>();
    get(base + path, { headers, agent: false }, (response) => {
      response.pause();
      readers.push(response);
      started.resolve(response);
    }).on("error", started.reject);
    const response = await started.promise;
    assert.equal(response.statusCode, 200);
    return response;
  };
  const read = async (path: string) => {
    const response = await fetch(base + path, { headers });
    await response.arrayBuffer();
    return response.status;
  };
  const seed = (textBytes: Buffer) => {
    const recording = Buffer.alloc(12 * mib, 1);
    const wav = refOf(id, "wav", recording);
    const text = refOf(id, "text", textBytes);
    storage.objects.set(wav.key, recording);
    storage.objects.set(text.key, textBytes);
    world.records.set(id, {
      id,
      createdAt: 1,
      source: "mac",
      audio: "wav",
      text,
      wav,
      version: 1,
    });
  };
  return { base, pause, read, seed, server, world };
};

test("a paused audio download at the count limit leaves small history, previews and saves available", async () => {
  const { base, pause, read, seed, world } = await setup({
    CAPTURE_MAX_DOWNLOADS: "1",
  });
  seed(Buffer.from("caption"));
  await pause(audio);
  const calls = () =>
    world.sent.filter((entry) => entry.functionId === "storage::presignUrl")
      .length;
  const before = calls();
  assert.equal(await read(audio), 503);
  assert.equal(calls(), before);
  assert.equal(await read("recent"), 200);
  assert.equal(await read("previews"), 200);
  const saved = await fetch(`${base}items/${second}`, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      id: second,
      createdAt: 2,
      source: "mac",
      audio: "",
      text: "Still saving",
    }),
  });
  assert.equal(saved.status, 201);
  assert.deepEqual(await saved.json(), { id: second });
  seed(Buffer.alloc(1024 * 1024, 97));
  assert.equal(await read("recent"), 503);
});

test("disk and WAV share one byte budget that returns on disconnect", async () => {
  const { pause, read, seed, server } = await setup({
    CAPTURE_MAX_DOWNLOAD_BYTES: String(16 * mib),
  });
  seed(Buffer.alloc(12 * mib, 97));
  const closed = Promise.withResolvers<boolean>();
  server.once("request", (_request, response) => {
    response.once("close", () => {
      closed.resolve(true);
    });
  });
  const stalled = await pause(audio);
  assert.equal(await read("recent"), 503);
  assert.equal(await read("previews"), 200);
  stalled.destroy();
  await closed.promise;
  assert.equal(await read("recent"), 200);
});

test("the byte limit counts escaped JSON and releases the partial reservation on failure", async () => {
  const { read, seed } = await setup({
    CAPTURE_MAX_DOWNLOAD_BYTES: String(3 * mib),
  });
  seed(Buffer.alloc(mib, 1));
  assert.equal(await read("recent"), 503);
  seed(Buffer.alloc(2 * mib, 97));
  assert.equal(await read("recent"), 200);
});

test("the overall deadline frees a download before the default idle timeout", async () => {
  const { pause, read, seed, server } = await setup({
    CAPTURE_MAX_DOWNLOADS: "1",
    CAPTURE_DOWNLOAD_SECONDS: "1",
  });
  seed(Buffer.from("small"));
  const closed = Promise.withResolvers<boolean>();
  server.once("request", (_request, response) => {
    response.once("close", () => {
      closed.resolve(response.writableFinished);
    });
  });
  await pause(audio);
  assert.equal(await closed.promise, false);
  assert.equal(await read(audio), 200);
});

test("two histories preparing at storage refuse a third until preparation ends", async () => {
  const held: (() => void)[] = [];
  const both = Promise.withResolvers<boolean>();
  const data = Buffer.from("short");
  const storage = createServer((_request, response) => {
    if (held.length < 2) {
      held.push(() => {
        response.end(data);
      });
      if (held.length === 2) {
        both.resolve(true);
      }
      return;
    }
    response.end(data);
  });
  onTestFinished(() => {
    storage.close();
    storage.closeAllConnections();
  });
  storage.listen(0, "127.0.0.1");
  await once(storage, "listening");
  const address = storage.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const { read, seed } = await setup({}, `http://127.0.0.1:${address.port}/`);
  seed(data);
  const first = read("recent");
  const next = read("recent");
  await both.promise;
  const status = await read("recent");
  for (const send of held) {
    send();
  }
  assert.deepEqual(await Promise.all([first, next]), [200, 200]);
  assert.equal(status, 503);
  assert.equal(await read("recent"), 200);
});

test("a paused disk response keeps its reservation while small history remains available", async () => {
  const { pause, read, seed } = await setup({ CAPTURE_MAX_DOWNLOADS: "1" });
  seed(Buffer.alloc(12 * mib, 97));
  await pause("recent");
  assert.equal(await read("recent"), 503);
  assert.equal(await read(audio), 503);
  seed(Buffer.from("short caption"));
  assert.equal(await read("recent"), 200);
});
