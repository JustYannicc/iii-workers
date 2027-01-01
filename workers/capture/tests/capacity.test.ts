import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, serve, waitFor } from "iii-effect";
import { queueStatus } from "iii-effect-adapters/device-notice";
import { onTestFinished, test } from "vitest";

import { status } from "../src/contracts.ts";
import { statusLive } from "../src/handlers.ts";
import { admission, savePolicy, settings } from "../src/settings.ts";
import { save } from "../src/store.ts";
import { privateState, storageServer, storeWorld } from "./store-stand-ins.ts";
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
    decode({ generateTitles: false, titleOlderNotes: false }).maxStoredMib,
    65_536
  );
  for (const maxStoredMib of [0, -1, 1.5, 16_777_217]) {
    assert.throws(() => decode({ maxStoredMib }));
  }
});

test("the last byte fits, retries confirm and new originals wait without evicting anything", async () => {
  const { port, close, records, storage, itemHeader, queue, sent } =
    await startListener({}, 1);
  onTestFinished(close);
  const original = note({ text: "é".repeat(mib / 2) });
  assert.equal(
    await exchange(port, putText(original)),
    answered(201, receipt(ID))
  );
  await Effect.runPromise(
    waitFor("the early warning", () => queue.handed.length === 1)
  );
  const before = new Map(storage.objects);
  assert.equal(
    await exchange(port, putText(note({ id: OTHER_ID, text: "x" }))),
    refused(503)
  );
  await Effect.runPromise(
    waitFor("the refusal notice", () => queue.handed.length === 2)
  );
  const [near, full] = queue.handed;
  assert.ok(near && full);
  assert.match(near.title, /90% full/u);
  assert.match(full.title, /couldn’t save/u);
  assert.notEqual(near.deliveryId, full.deliveryId);
  for (const notice of queue.handed) {
    assert.match(notice.body, /Raise “Stored originals \(MiB\)”/u);
    assert.match(notice.body, /wait on your device/u);
    assert.doesNotMatch(JSON.stringify(notice), /é|f39440d4|0b9e3c64/u);
  }
  const checks = () =>
    sent.filter(({ functionId }) => functionId === queueStatus.id).length;
  const beforeRetry = checks();
  assert.equal(
    await exchange(port, putText(original)),
    answered(200, receipt(ID))
  );
  assert.equal(checks(), beforeRetry);
  assert.equal(await exchange(port, putText(note())), refused(409));
  const audio = note({ id: OTHER_ID, audio: "wav", text: "" });
  const head = request("PUT", `/v1/items/${OTHER_ID}`, [
    OWNER,
    ["Content-Type", "audio/wav"],
    [itemHeader, metadata(audio)],
    ["Content-Length", "16044"],
  ]);
  assert.equal(await exchange(port, head), refused(503));
  await Effect.runPromise(
    waitFor("the WAV refusal", () => queue.handed.length === 3)
  );
  assert.equal(queue.handed[2]?.deliveryId, full.deliveryId);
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
        generateTitles: false,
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
  const { port, close, itemHeader, storage, sent } = await startListener(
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
  assert.ok(!sent.some(({ functionId }) => functionId === queueStatus.id));
});

test("saves from 90% up share a delivery ID until Monday UTC, even across worker restarts", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const { layer, queue, sent } = storeWorld(storage.base, storage.objects);
  const storeAt = async (
    id: string,
    text: string,
    time: string,
    expected: number
  ) => {
    await Effect.runPromise(
      Effect.gen(function* saveAt() {
        yield* TestClock.setTime(Date.parse(time));
        yield* save(note({ id, text }), undefined);
        yield* waitFor(
          "the early warning",
          () => queue.handed.length === expected
        );
      }).pipe(
        Effect.provideService(
          savePolicy,
          Effect.succeed({
            cleanTranscripts: false,
            maxBytes: 100,
            titleEnabledAtSave: false,
            transcribeNewRecordings: false,
          })
        ),
        Effect.provide(Layer.merge(layer, TestClock.layer()))
      )
    );
  };
  await storeAt(ID, "a".repeat(90), "2026-01-05T00:00:00Z", 1);
  await storeAt(OTHER_ID, "b", "2026-01-11T23:59:59Z", 2);
  await storeAt(
    "12345678-aaaa-4321-8000-000000000001",
    "c",
    "2026-01-12T00:00:00Z",
    3
  );
  // The test queue records every handoff. The real queue delivers each ID once.
  const [first, second, nextWeek] = queue.handed;
  assert.ok(first && second && nextWeek);
  assert.equal(first.deliveryId, second.deliveryId);
  assert.notEqual(first.deliveryId, nextWeek.deliveryId);
  assert.match(first.deliveryId, /^capture-storage-near-\d+$/u);
  assert.equal(
    sent.filter(({ functionId }) => functionId === privateState.list.id).length,
    3
  );
});

test("an oversized original gets the same 503 while the notice is held up", async () => {
  const { port, close, delivery, queue, sent } = await startListener({}, 1);
  onTestFinished(close);
  const release = Promise.withResolvers<undefined>();
  onTestFinished(() => {
    release.resolve(undefined);
  });
  delivery.beforeSend = Effect.promise(async () => {
    await release.promise;
  });
  const original = note({ text: "x".repeat(mib + 1) });
  assert.equal(await exchange(port, putText(original)), refused(503));
  assert.ok(
    !sent.some(({ functionId }) => functionId === privateState.list.id)
  );
  assert.equal(queue.handed.length, 0);
  release.resolve(undefined);
  await Effect.runPromise(
    waitFor("the delayed notice", () => queue.handed.length === 1)
  );
  assert.match(queue.handed[0]?.title ?? "", /couldn’t save/u);
});

test.each([false, true])(
  "saves and refusals stand when notices fail (device %s)",
  async (device) => {
    const { port, close, queue, records, sent } = await startListener({}, 1);
    onTestFinished(close);
    queue.device = device;
    queue.answer = "OutboxUnavailable";
    const item = note({ text: "x".repeat(mib) });
    assert.equal(
      await exchange(port, putText(item)),
      answered(201, receipt(ID))
    );
    assert.equal(
      await exchange(port, putText(note({ id: OTHER_ID }))),
      refused(503)
    );
    await Effect.runPromise(
      waitFor("both notice checks", () =>
        device
          ? queue.handed.length === 2
          : sent.filter(({ functionId }) => functionId === queueStatus.id)
              .length === 2
      )
    );
    assert.equal(queue.handed.length, device ? 2 : 0);
    assert.deepEqual([...records.keys()], [ID]);
  }
);

test("status only reads the index on request and counts the original bytes", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const layer = serve(statusLive).pipe(Layer.provideMerge(world.layer));
  await Effect.runPromise(
    Effect.gen(function* readUsage() {
      yield* save({ ...note({ text: "é" }), quote: "abc" }, undefined);
      world.sent.length = 0;
      const basic = yield* call(status, {});
      assert.equal(basic.storage, undefined);
      assert.ok(
        !world.sent.some(
          ({ functionId }) => functionId === privateState.list.id
        )
      );
      const measured = yield* call(status, { includeStorage: true });
      assert.deepEqual(measured.storage, {
        maxBytes: 65_536 * mib,
        usedBytes: 5,
      });
      assert.equal(
        world.sent.filter(
          ({ functionId }) => functionId === privateState.list.id
        ).length,
        1
      );
      assert.ok(
        !world.sent.some(({ functionId }) => functionId.startsWith("storage::"))
      );
    }).pipe(Effect.provide(layer))
  );
});
