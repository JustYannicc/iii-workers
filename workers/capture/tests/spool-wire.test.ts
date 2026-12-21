import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";

import { onTestFinished, test, vi } from "vitest";

import * as files from "../src/response-store.ts";
import { exchange, open } from "./wire-client.ts";
import {
  answered,
  get,
  ID,
  note,
  OTHER_ID,
  putText,
  putWav,
  receipt,
  refused,
  wavOf,
} from "./wire-fixtures.ts";
import { startListener } from "./wire-harness.ts";

const recording = note({ audio: "wav", text: "" });

test.each(["CAPTURE_DATA_DIR", "CAPTURE_SPOOL_DIR"])(
  "an unusable %s refuses recordings with 503 without blocking text",
  async (key) => {
    const { itemHeader, port, records, storage, close } = await startListener({
      [key]: import.meta.filename,
    });
    onTestFinished(close);
    assert.equal(
      await exchange(port, putWav(itemHeader, recording, wavOf(800))),
      refused(503)
    );
    assert.equal(records.size, 0);
    assert.equal(storage.objects.size, 0);
    assert.equal(
      await exchange(port, putText(note({ id: OTHER_ID }))),
      answered(201, receipt(OTHER_ID))
    );
  }
);

test("a recording uses private disk space under the data directory and round trips intact", async () => {
  const root = await mkdtemp(path.resolve("capture-spool-test-"));
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const directory = path.join(root, "data");
  const { itemHeader, port, close } = await startListener({
    CAPTURE_DATA_DIR: directory,
  });
  onTestFinished(close);
  const wav = wavOf(100_000);
  assert.equal(
    await exchange(port, putWav(itemHeader, recording, wav)),
    answered(201, receipt(ID))
  );
  assert.deepEqual(await readdir(directory), []);
  assert.equal(
    await exchange(port, get(`/v1/items/${ID}/audio`)),
    answered(200, wav, "audio/wav")
  );
});

test("a write failure during a partial upload answers 503 and releases the slot", async () => {
  const root = await mkdtemp(path.resolve("capture-write-test-"));
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const { port, itemHeader, storage, records, close } = await startListener({
    CAPTURE_SPOOL_DIR: root,
  });
  onTestFinished(close);
  const opening = vi.spyOn(files, "openPrivateFile");
  onTestFinished(() => {
    opening.mockRestore();
  });
  const request = putWav(itemHeader, recording, wavOf(100_000));
  const client = await open(port);
  onTestFinished(client.close);
  client.send(request.subarray(0, 16_384));
  // Observe real writes before ending the upload. Closing the descriptor forces
  // the next write to fail while the client is still waiting for a response.
  const file = await vi.waitFor(async () => {
    const [result] = opening.mock.results;
    assert.ok(result?.type === "return");
    const active = await result.value;
    const info = await active.stat();
    assert.ok(info.size > 0);
    assert.equal(info.nlink, 0);
    return active;
  });
  assert.equal(opening.mock.calls[0]?.[0], root);
  await file.close();
  client.send(request.subarray(16_384, 32_768));
  assert.equal(await client.answer(), refused(503));
  assert.equal(records.size, 0);
  assert.equal(storage.objects.size, 0);
  assert.equal(await exchange(port, request), answered(201, receipt(ID)));
  const [, second] = opening.mock.results;
  assert.ok(second?.type === "return");
  const closed = await second.value;
  assert.equal(closed.fd, -1);
});
