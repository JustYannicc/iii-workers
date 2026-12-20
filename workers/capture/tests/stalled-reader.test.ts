import assert from "node:assert/strict";
import { once } from "node:events";
import { get } from "node:http";
import type { IncomingMessage } from "node:http";

import { Effect, Exit, Layer, Predicate, Scope } from "effect";
import { test } from "vitest";

import { makeListener } from "../src/listener.ts";
import { refOf } from "../src/store-objects.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const login = "login.example";
const headers = { "tailscale-user-login": login };
const id = "30000000-0000-4000-8000-000000000001";
const next = "30000000-0000-4000-8000-000000000002";

test.each(["recent", `items/${id}`, `items/${id}/audio`])(
  "a stalled %s reader cannot hold saves and is disconnected",
  async (path) => {
    const storage = await storageServer();
    const world = storeWorld(storage.base, storage.objects);
    const bytes = Buffer.alloc(32 * 1024 * 1024, 97);
    const audio = path.endsWith("/audio");
    const object = refOf(id, audio ? "wav" : "text", bytes);
    storage.objects.set(object.key, bytes);
    world.records.set(id, {
      id,
      text: audio ? null : object,
      source: "mac",
      createdAt: 1,
      audio: audio ? "wav" : "",
      version: 1,
      wav: audio ? object : null,
    });
    const scope = Effect.runSync(Scope.make());
    const live = await Effect.runPromise(
      Layer.buildWithScope(world.layer, scope)
    );
    const server = await Effect.runPromise(
      makeListener(login, 1000).pipe(Effect.provide(live))
    );
    const closed = Promise.withResolvers<boolean>();
    server.once("request", (_request, response) => {
      response.once("close", () => {
        closed.resolve(response.writableFinished);
      });
    });
    let reader: IncomingMessage | undefined;
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert.ok(address !== null && !Predicate.isString(address));
      const base = `http://127.0.0.1:${address.port}/v1/`;
      const started = Promise.withResolvers<IncomingMessage>();
      get(base + path, { headers, agent: false }, (response) => {
        response.pause();
        started.resolve(response);
      }).on("error", started.reject);
      reader = await started.promise;
      assert.equal(reader.statusCode, 200);
      const response = await fetch(`${base}items/${next}`, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          id: next,
          source: "mac",
          audio: "",
          createdAt: 2,
          text: "Still saving",
        }),
      });
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), { id: next });
      assert.ok(world.records.has(next));
      const other = await fetch(`${base}items/${next}`, { headers });
      assert.equal(other.status, 200);
      assert.match(await other.text(), /Still saving/u);
      assert.equal(await closed.promise, false);
    } finally {
      reader?.destroy();
      server.close();
      server.closeAllConnections();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await storage.close();
    }
  }
);

test("two paused histories and a paused WAV leave all read routes available", async () => {
  const storage = await storageServer();
  const world = storeWorld(storage.base, storage.objects);
  const bytes = Buffer.alloc(12 * 1024 * 1024, 97);
  const text = refOf(id, "text", bytes);
  const wav = refOf(id, "wav", bytes);
  storage.objects.set(text.key, bytes);
  storage.objects.set(wav.key, bytes);
  world.records.set(id, {
    id,
    text,
    wav,
    audio: "wav",
    source: "mac",
    createdAt: 1,
    version: 1,
  });
  const other = Buffer.from("another device");
  const smallWav = refOf(next, "wav", other);
  storage.objects.set(smallWav.key, other);
  world.records.set(next, {
    id: next,
    text: null,
    wav: smallWav,
    audio: "wav",
    source: "mac",
    createdAt: 2,
    version: 1,
  });
  const scope = Effect.runSync(Scope.make());
  const live = await Effect.runPromise(
    Layer.buildWithScope(world.layer, scope)
  );
  const server = await Effect.runPromise(
    makeListener(login).pipe(Effect.provide(live))
  );
  const paused: IncomingMessage[] = [];
  let closed = 0;
  server.on("request", (request, response) => {
    if (request.headers["x-pause"] === "1") {
      response.once("close", () => {
        closed += 1;
      });
    }
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address !== null && !Predicate.isString(address));
    const base = `http://127.0.0.1:${address.port}/v1/`;
    const pause = async (path: string) => {
      const started = Promise.withResolvers<IncomingMessage>();
      get(
        base + path,
        { headers: { ...headers, "x-pause": "1" }, agent: false },
        (response) => {
          response.pause();
          paused.push(response);
          started.resolve(response);
        }
      ).on("error", started.reject);
      const reader = await started.promise;
      assert.equal(reader.statusCode, 200);
    };
    await pause("recent");
    await pause(`items/${id}`);
    await pause(`items/${id}/audio`);
    const [audio, previews, detail, history] = await Promise.all(
      [`items/${next}/audio`, "previews", `items/${next}`, "recent"].map(
        async (path) => await fetch(base + path, { headers })
      )
    );
    assert.equal(audio?.status, 200);
    assert.equal(await audio.text(), other.toString());
    assert.equal(previews?.status, 200);
    assert.equal(detail?.status, 200);
    assert.equal(history?.status, 200);
    await Promise.all([
      previews.arrayBuffer(),
      detail.arrayBuffer(),
      history.arrayBuffer(),
    ]);
    assert.equal(closed, 0);
  } finally {
    for (const reader of paused) {
      reader.destroy();
    }
    server.close();
    server.closeAllConnections();
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await storage.close();
  }
});
