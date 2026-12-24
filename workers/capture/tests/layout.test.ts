// How captures are kept, as WIRE.md writes it down: one record per capture in the claimed state
// scope `capture.items` under its id, and its text and WAV as objects under
// `captures/<sha256(id)>/<kind>-<sha256(bytes)>`. The fixture below is built here from that
// description, not from the worker's code, so a capture kept by the first published version reads
// back unchanged, and new captures keep the same original references.
import assert from "node:assert/strict";

import { onTestFinished, test } from "vitest";

import { exchange } from "./wire-client.ts";
import {
  answered,
  get,
  ID,
  json,
  note,
  OTHER_ID,
  putText,
  putWav,
  receipt,
  refused,
  sha256,
  wavOf,
} from "./wire-fixtures.ts";
import type { Item } from "./wire-fixtures.ts";
import { startListener } from "./wire-harness.ts";

/** An object reference as the index keeps it. */
const objectRef = (id: string, kind: "text" | "wav", bytes: Uint8Array) => ({
  bytes: bytes.byteLength,
  key: `captures/${sha256(Buffer.from(id, "utf-8"))}/${kind}-${sha256(bytes)}`,
  sha256: sha256(bytes),
});

/** The record and objects the first published version kept for `item`. */
const kept = (item: Item, wav?: Uint8Array) => {
  const text = Buffer.from(item.text, "utf-8");
  const record = {
    audio: item.audio,
    createdAt: item.createdAt,
    id: item.id,
    source: item.source,
    text: text.byteLength === 0 ? null : objectRef(item.id, "text", text),
    version: 1 as const,
    wav: wav === undefined ? null : objectRef(item.id, "wav", wav),
  };
  const objects = new Map<string, Buffer>();
  if (record.text !== null) {
    objects.set(record.text.key, text);
  }
  if (record.wav !== null && wav !== undefined) {
    objects.set(record.wav.key, Buffer.from(wav));
  }
  return { objects, record };
};

const listener = async () => {
  const started = await startListener();
  onTestFinished(started.close);
  return started;
};

const captureObjects = (objects: ReadonlyMap<string, Buffer>) =>
  new Map([...objects].filter(([key]) => key.startsWith("captures/")));

test("captures kept in the first layout read back, retry and conflict as before (WIRE: layout)", async () => {
  const { itemHeader, port, records, storage } = await listener();
  const spoken = note({ audio: "wav", source: "android", text: "said ☀" });
  const wav = wavOf(400, 5);
  const typed = note({ createdAt: 1_700_000_000_001, id: OTHER_ID });
  for (const [item, audio] of [
    [spoken, wav],
    [typed, undefined],
  ] as const) {
    const { objects, record } = kept(item, audio);
    records.set(item.id, record);
    for (const [key, bytes] of objects) {
      storage.objects.set(key, bytes);
    }
  }
  assert.equal(
    await exchange(port, get("/v1/recent")),
    answered(200, json([typed, spoken]))
  );
  assert.equal(
    await exchange(port, get(`/v1/items/${ID}/audio`)),
    answered(200, wav, "audio/wav")
  );
  assert.equal(
    await exchange(port, putWav(itemHeader, spoken, wav)),
    answered(200, receipt(ID))
  );
  assert.equal(
    await exchange(port, putText(typed)),
    answered(200, receipt(OTHER_ID))
  );
  assert.equal(
    await exchange(port, putWav(itemHeader, spoken, wavOf(400, 6))),
    refused(409)
  );
  assert.equal(
    await exchange(port, putText({ ...typed, text: "other" })),
    refused(409)
  );
});

test("new captures keep original references and record the title setting (WIRE: layout)", async () => {
  const { claims, itemHeader, port, records, storage } = await listener();
  const spoken = note({ audio: "wav", source: "ride", text: "and words" });
  const wav = wavOf(400, 9);
  const typed = note({ id: OTHER_ID, source: "clip" });
  assert.equal(
    await exchange(port, putWav(itemHeader, spoken, wav)),
    answered(201, receipt(ID))
  );
  assert.equal(
    await exchange(port, putText(typed)),
    answered(201, receipt(OTHER_ID))
  );
  // The index is the one scope the worker claimed, `capture.items`, keyed by the capture's id.
  assert.deepEqual([...claims], ["capture.items"]);
  const first = kept(spoken, wav);
  const second = kept(typed);
  assert.deepEqual(
    new Map(records),
    new Map([
      // 400 frames at 16 kHz.
      [ID, { ...first.record, seconds: 0.03, titleEnabledAtSave: false }],
      [OTHER_ID, { ...second.record, titleEnabledAtSave: false }],
    ])
  );
  assert.deepEqual(
    captureObjects(storage.objects),
    new Map([...first.objects, ...second.objects])
  );
});
