import assert from "node:assert/strict";
import { once } from "node:events";

import { Effect, Layer, Predicate, Scope, Exit, Schema } from "effect";
import { test } from "vitest";

import { PreviewSchema } from "../src/contracts.ts";
import { makeListener } from "../src/listener.ts";
import { validAudio } from "../src/validation.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const id = "f39440d4-146c-42dc-bc2d-86fe069f5573";
const note = {
  id,
  source: "mac",
  audio: "",
  createdAt: 123_456,
  text: "A short thought ☀",
};
const login = "login.example";
const headers = {
  "tailscale-user-login": login,
  "content-type": "application/json",
};

test("only the configured account can save an original, retry it and read history", async () => {
  const storage = await storageServer();
  const world = storeWorld(storage.base, storage.objects);
  const scope = Effect.runSync(Scope.make());
  const live = await Effect.runPromise(
    Layer.buildWithScope(world.layer, scope)
  );
  const server = await Effect.runPromise(
    makeListener(login).pipe(Effect.provide(live))
  );
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address !== null && !Predicate.isString(address));
    const base = `http://127.0.0.1:${String(address.port)}/v1`;
    const url = `${base}/items/${id}`;
    const history = `${base}/recent`;
    const anonymous = await fetch(history);
    assert.equal(anonymous.status, 403);
    const other = await fetch(history, {
      headers: { "tailscale-user-login": "other.example" },
    });
    assert.equal(other.status, 403);
    const put = async (text: string) =>
      await fetch(url, {
        method: "PUT",
        headers,
        body: JSON.stringify({ ...note, text }),
      });
    const blank = await put(" ");
    assert.equal(blank.status, 400);
    const first = await put(note.text);
    assert.equal(first.status, 201);
    assert.deepEqual(await first.json(), { id });
    const retry = await put(note.text);
    assert.equal(retry.status, 200);
    const changed = await put("replacement");
    assert.equal(changed.status, 409);
    const page = await fetch(history, { headers });
    const summary = { ...note, title: note.text, truncated: false };
    assert.deepEqual(await page.json(), [summary]);
    const denied = await fetch(url);
    assert.equal(denied.status, 403);
    const missing = await fetch(
      `${base}/items/d8544bef-fbb5-470e-ac63-9cbbd0427e9c`,
      { headers }
    );
    assert.equal(missing.status, 404);

    const long = {
      ...note,
      source: "windows",
      id: "d8544bef-fbb5-470e-ac63-9cbbd0427e9c",
      text: "漢字🍊".repeat(130_000),
    };
    const large = await fetch(`${base}/items/${long.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(long),
    });
    assert.equal(large.status, 201);
    const saved = await fetch(history, { headers });
    const body = await saved.text();
    assert.ok(Buffer.byteLength(body) < 2000);
    const [preview, previous] = Schema.decodeUnknownSync(
      Schema.Array(PreviewSchema)
    )(JSON.parse(body));
    assert.ok(preview);
    assert.deepEqual(previous, summary);
    assert.equal(preview.id, long.id);
    assert.equal(preview.truncated, true);
    assert.equal(preview.text, long.text.slice(0, 280));
    const full = await fetch(`${base}/items/${long.id}`, { headers });
    assert.equal(full.status, 200);
    assert.deepEqual(await full.json(), { ...long, title: preview.title });
  } finally {
    server.close();
    server.closeAllConnections();
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await storage.close();
  }
});

test("accept complete PCM frames only", () => {
  const wav = Buffer.from(
    "524946462800000057415645666d74201000000001000100803e0000007d000002001000646174610400000001000200",
    "hex"
  );
  assert.ok(validAudio(wav));
  assert.ok(!validAudio(wav.subarray(0, 47)));
  wav.writeUInt32LE(3, 40);
  assert.ok(!validAudio(wav));
});
