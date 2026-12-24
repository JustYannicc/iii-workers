import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { onTestFinished, test } from "vitest";

import { admission, settings } from "../src/settings.ts";
import { save } from "../src/store.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";
import { exchange, request } from "./wire-client.ts";
import {
  answered,
  get,
  ID,
  json,
  metadata,
  note,
  OTHER_ID,
  OWNER,
  putText,
  putWav,
  receipt,
  refused,
  wavOf,
} from "./wire-fixtures.ts";
import { startListener } from "./wire-harness.ts";

const mib = 1024 * 1024;

test("old settings acquire the 64 GiB default and the limit must be a positive integer", () => {
  const decode = Schema.decodeUnknownSync(settings.schema);
  assert.equal(
    decode({ titleModel: "", titleOlderNotes: false }).maxStoredMib,
    65_536
  );
  for (const maxStoredMib of [0, -1, 1.5, 16_777_217]) {
    assert.throws(() => decode({ maxStoredMib }));
  }
});

test("the last byte fits, retries confirm and new originals wait without evicting anything", async () => {
  const { port, close, records, storage, itemHeader } = await startListener(
    {},
    1
  );
  onTestFinished(close);
  const original = note({ text: "é".repeat(mib / 2) });
  assert.equal(
    await exchange(port, putText(original)),
    answered(201, receipt(ID))
  );
  const before = new Map(storage.objects);
  assert.equal(
    await exchange(port, putText(note({ id: OTHER_ID, text: "x" }))),
    refused(503)
  );
  assert.equal(
    await exchange(port, putText(original)),
    answered(200, receipt(ID))
  );
  assert.equal(await exchange(port, putText(note())), refused(409));
  const audio = note({ id: OTHER_ID, audio: "wav", text: "" });
  const head = request("PUT", `/v1/items/${OTHER_ID}`, [
    OWNER,
    ["Content-Type", "audio/wav"],
    [itemHeader, metadata(audio)],
    ["Content-Length", "16044"],
  ]);
  assert.equal(await exchange(port, head), refused(503));
  assert.deepEqual([...records.keys()], [ID]);
  assert.deepEqual(storage.objects, before);
});

test("WAV bytes and the UTF-8 caption count together, including on a retry", async () => {
  const { port, close, itemHeader } = await startListener({}, 1);
  onTestFinished(close);
  const wav = wavOf((mib - 46) / 2);
  const item = note({ audio: "wav", text: "é" });
  assert.equal(
    await exchange(port, putWav(itemHeader, { ...item, text: "éx" }, wav)),
    refused(503)
  );
  assert.equal(
    await exchange(port, putWav(itemHeader, item, wav)),
    answered(201, receipt(ID))
  );
  assert.equal(
    await exchange(port, putWav(itemHeader, item, wav)),
    answered(200, receipt(ID))
  );
});

test("two concurrent saves cannot both claim the last space", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const layer = admission.pipe(
    Layer.provide(
      settings.of({
        transcribeNewRecordings: false,
        maxStoredMib: 1,
        titleModel: "",
        cleanupInstructions: "",
        cleanupModel: "",
        titleOlderNotes: false,
      })
    ),
    Layer.provideMerge(world.layer)
  );
  const saves = [ID, OTHER_ID].map((id) =>
    save(note({ id, text: "x".repeat(600_000) }), undefined).pipe(
      Effect.match({
        onFailure: (error) => error.reason,
        onSuccess: () => "saved",
      })
    )
  );
  const outcomes = await Effect.runPromise(
    Effect.all(saves, { concurrency: 2 }).pipe(Effect.provide(layer))
  );
  assert.deepEqual(outcomes.toSorted(), ["saved", "unavailable"]);
  assert.equal(world.records.size, 1);
});

test("unread settings leave reads available but new writes cannot spend an unknown budget", async () => {
  const { port, close, itemHeader, storage } = await startListener(
    {},
    "unread"
  );
  onTestFinished(close);
  assert.equal(
    await exchange(port, get("/v1/recent")),
    answered(200, json([]))
  );
  assert.equal(
    await exchange(port, get("/v1/previews")),
    answered(200, json([]))
  );
  assert.equal(await exchange(port, get(`/v1/items/${ID}`)), refused(404));
  assert.equal(
    await exchange(port, get(`/v1/items/${ID}/audio`)),
    refused(404)
  );
  assert.equal(await exchange(port, putText(note())), refused(503));
  assert.equal(
    await exchange(port, putWav(itemHeader, note({ audio: "wav" }), wavOf(8))),
    refused(503)
  );
  assert.equal(storage.objects.size, 0);
});
