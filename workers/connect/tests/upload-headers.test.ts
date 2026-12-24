import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { defineService } from "../src/kit.ts";
import { whyNot } from "../src/services.ts";
import { asAccount, makeWorld } from "./harness.ts";

const files = defineService({
  api: {
    base_url: "https://files.example.com",
    send_headers: ["x-goog-upload-content-type", "x-goog-upload-protocol"],
  },
  auth: { in: "header", name: "x-fixture-account", type: "api_key" },
  id: "files",
  name: "Files",
});
const data = Buffer.from([0, 255, 128, 1]);
const bytes = {
  base64: data.toString("base64"),
  content_type: "application/octet-stream",
};
const upload = { method: "POST", path: "/v1/uploads" } as const;
const headers = (type: string) => ({
  "X-Goog-Upload-Content-Type": type,
  "X-Goog-Upload-Protocol": "raw",
});

interface Upload {
  readonly body: Buffer;
  readonly headers: Headers;
  readonly method: string;
  readonly url: string;
}

// Run the kit and connect::request together with an in-memory HTTP transport.
const fixture = (sent: Upload[]) => {
  const live = serve(requestLive).pipe(
    Layer.provideMerge(makeWorld({ caller: { worker: "connect" } }).layer)
  );
  return Layer.provide(
    live,
    Layer.succeed(FetchHttpClient.Fetch, async (input, init) => {
      const request = new Request(input, init);
      sent.push({
        body: Buffer.from(await request.arrayBuffer()),
        headers: request.headers,
        method: request.method,
        url: request.url,
      });
      return new Response("uploaded");
    })
  );
};

const setup = Effect.gen(function* setup() {
  const { service } = files;
  assert.equal(whyNot(service), undefined);
  yield* services.set(service.id, service);
  const link = (key: string) =>
    linkNewKeyLive
      .handler({ key, service: service.id })
      .pipe(Effect.flatMap(asAccount));
  yield* link("fixture-first");
  return yield* link("fixture-second");
});

test("a raw upload sends the file type separately from the body type for the selected account", async () => {
  const sent: Upload[] = [];
  const replies = await Effect.runPromise(
    Effect.gen(function* sendFiles() {
      const { account } = yield* setup;
      const named = yield* files.send({
        ...upload,
        account,
        bytes,
        headers: headers("image/png"),
      });
      const byDefault = yield* files.send({
        ...upload,
        bytes,
        headers: headers("video/mp4"),
      });
      return [named, byDefault];
    }).pipe(Effect.provide(fixture(sent)))
  );
  assert.deepEqual(replies, ["uploaded", "uploaded"]);
  assert.deepEqual(
    sent.map((request) => [
      request.headers.get("x-fixture-account"),
      request.headers.get("x-goog-upload-content-type"),
    ]),
    [
      ["fixture-second", "image/png"],
      ["fixture-first", "video/mp4"],
    ]
  );
  for (const request of sent) {
    assert.equal(request.url, "https://files.example.com/v1/uploads");
    assert.equal(request.method, "POST");
    assert.equal(
      request.headers.get("content-type"),
      "application/octet-stream"
    );
    assert.equal(request.headers.get("x-goog-upload-protocol"), "raw");
    assert.deepEqual(request.body, data);
  }
});

test("an upload with an undeclared header never reaches the service", async () => {
  const sent: Upload[] = [];
  const refusal = await Effect.runPromise(
    Effect.gen(function* undeclared() {
      const { account } = yield* setup;
      return yield* Effect.flip(
        requestLive.handler({
          ...upload,
          account,
          body_base64: bytes.base64,
          content_type: bytes.content_type,
          headers: {
            ...headers("image/png"),
            "X-Goog-Upload-File-Name": "photo.png",
          },
          service: files.service.id,
        })
      );
    }).pipe(Effect.provide(fixture(sent)))
  );
  assert.equal(refusal._tag, "RequestRefused");
  assert.deepEqual(sent, []);
});
