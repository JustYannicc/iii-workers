import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Predicate } from "effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { sendDetail, sendOriginals } from "../src/detail-response.ts";
import { refOf } from "../src/store-objects.ts";
import type { CaptureRecord } from "../src/store-record.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const makeRecord = (
  id: string,
  text: CaptureRecord["text"],
  extra: Partial<CaptureRecord> = {}
): CaptureRecord => ({
  audio: "",
  createdAt: 1_700_000_000_000,
  id,
  source: "mac",
  text,
  version: 1,
  wav: null,
  ...extra,
});

const serve = async (
  effect: (
    res: import("node:http").ServerResponse
  ) => Effect.Effect<void, unknown, IIIWorker>,
  layer: ReturnType<typeof storeWorld>["layer"]
) => {
  let failure = false;
  let headersSentAtFailure: boolean | undefined;
  const server = createServer((_request, response) => {
    Effect.runFork(
      effect(response).pipe(
        Effect.provide(layer),
        Effect.catchCause(() =>
          Effect.sync(() => {
            failure = true;
            headersSentAtFailure = response.headersSent;
            if (response.headersSent) {
              response.destroy();
            } else {
              response.writeHead(503).end();
            }
          })
        )
      )
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const response = await fetch(`http://127.0.0.1:${address.port}/`);
  return {
    close: async () => {
      server.close();
      await once(server, "close");
    },
    failure: () => failure,
    headersSentAtFailure: () => headersSentAtFailure,
    response,
  };
};

test("legacy originals stream large escaped Unicode text into the exact five-field JSON shape", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const id = "7f2ba43e-9154-4662-8ed1-d55ffb8aed14";
  const text = 'quote " slash / newline\n emoji 🧠'.repeat(70_000);
  const bytes = Buffer.from(text, "utf-8");
  const ref = refOf(id, "text", bytes);
  storage.objects.set(ref.key, bytes);
  const record = makeRecord(id, ref);
  const endpoint = await serve(
    (res) => sendOriginals(res, "files", [record]),
    world.layer
  );
  onTestFinished(endpoint.close);

  assert.equal(endpoint.failure(), false);
  assert.equal(endpoint.response.status, 200);
  assert.equal(
    Number(endpoint.response.headers.get("content-length")),
    Buffer.byteLength(
      JSON.stringify([
        {
          audio: "",
          createdAt: record.createdAt,
          id,
          source: "mac",
          text,
        },
      ])
    )
  );
  assert.deepEqual(await endpoint.response.json(), [
    {
      audio: "",
      createdAt: record.createdAt,
      id,
      source: "mac",
      text,
    },
  ]);
});

test("full detail streams original text and transcript and adds a title", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const id = "819b0d2a-c7bd-45e6-a853-cc561db4d9d8";
  const text = "The full unbounded original 😄\n".repeat(90_000);
  const transcript = "The saved machine transcript stays separate. 🧠";
  const title = "A generated title";
  const textRef = refOf(id, "text", Buffer.from(text));
  const transcriptRef = refOf(
    `${id}/transcript`,
    "text",
    Buffer.from(transcript)
  );
  const titleRef = refOf(`${id}/title`, "text", Buffer.from(title));
  storage.objects.set(textRef.key, Buffer.from(text));
  storage.objects.set(transcriptRef.key, Buffer.from(transcript));
  storage.objects.set(titleRef.key, Buffer.from(title));
  const record = makeRecord(id, textRef, {
    title: titleRef,
    transcript: transcriptRef,
  });
  const endpoint = await serve(
    (res) => sendDetail(res, "files", record),
    world.layer
  );
  onTestFinished(endpoint.close);

  assert.equal(endpoint.failure(), false);
  assert.equal(endpoint.response.status, 200);
  assert.deepEqual(await endpoint.response.json(), {
    audio: "",
    createdAt: record.createdAt,
    id,
    source: "mac",
    text,
    title,
    transcript,
  });
});

test("storage mismatch fails before the response sends headers", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const id = "df48d672-6e17-4fc7-a195-50b1c4c76cee";
  const expected = Buffer.from("known original");
  const ref = refOf(id, "text", expected);
  storage.objects.set(ref.key, Buffer.from("wrong original"));
  const record = makeRecord(id, ref);
  const endpoint = await serve(
    (res) => sendDetail(res, "files", record),
    world.layer
  );
  onTestFinished(endpoint.close);

  assert.equal(endpoint.response.status, 503);
  assert.equal(endpoint.headersSentAtFailure(), false);
  assert.equal(endpoint.failure(), true);
});

test("legacy history strips one initial BOM for streamed and batched rows", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const originals = Array.from({ length: 12 }, (_, index) => ({
    audio: "",
    createdAt: 1_700_000_000_000,
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    source: "mac",
    text: `\uFEFF${index} ${"🤖".repeat(index === 4 ? 50_000 : 2)}`,
  }));
  const records = originals.map(({ id, text }) => {
    const bytes = Buffer.from(`\uFEFF${text}`);
    const ref = refOf(id, "text", bytes);
    storage.objects.set(ref.key, bytes);
    return makeRecord(id, ref);
  });
  const endpoint = await serve(
    (res) => sendOriginals(res, "files", records),
    world.layer
  );
  onTestFinished(endpoint.close);
  const expected = JSON.stringify(originals);
  assert.equal(
    endpoint.response.headers.get("content-length"),
    String(Buffer.byteLength(expected))
  );
  assert.equal(await endpoint.response.text(), expected);
});
