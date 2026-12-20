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

test.each(["recent", `items/${id}`])(
  "a stalled %s reader cannot hold saves and is disconnected",
  async (path) => {
    const storage = await storageServer();
    const world = storeWorld(storage.base, storage.objects);
    const bytes = Buffer.alloc(32 * 1024 * 1024, 97);
    const text = refOf(id, "text", bytes);
    storage.objects.set(text.key, bytes);
    world.records.set(id, {
      id,
      text,
      source: "mac",
      createdAt: 1,
      audio: "",
      version: 1,
      wav: null,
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
