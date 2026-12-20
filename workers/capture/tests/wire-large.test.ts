// The largest a device may send, accepted whole: a 256 MiB recording and 32 KiB of metadata. In a
// file of its own, so the recording's memory is this process's alone.
import assert from "node:assert/strict";

import { onTestFinished, test } from "vitest";

import { exchange, request } from "./wire-client.ts";
import {
  answered,
  ID,
  json,
  metadata,
  note,
  OWNER,
  putWav,
  receipt,
  refused,
  sha256,
  wavOf,
} from "./wire-fixtures.ts";
import { startListener } from "./wire-harness.ts";

const MAX_AUDIO = 256 * 1024 * 1024;

test("limits: a recording of exactly 256 MiB is kept and read back whole (WIRE: limits)", async () => {
  const { itemHeader, port, storage, close } = await startListener();
  onTestFinished(close);
  const item = note({ audio: "wav", text: "" });
  const wav = wavOf((MAX_AUDIO - 44) / 2, 0);
  assert.equal(wav.byteLength, MAX_AUDIO);
  assert.equal(
    await exchange(port, putWav(itemHeader, item, wav)),
    answered(201, receipt(ID))
  );
  const kept = [...storage.objects.entries()].filter(([key]) =>
    key.startsWith("captures/")
  );
  assert.deepEqual(
    kept.map(([key, bytes]) => [key, bytes.byteLength]),
    [[`captures/${sha256(Buffer.from(ID))}/wav-${sha256(wav)}`, MAX_AUDIO]]
  );
  const answer = await exchange(
    port,
    request("GET", `/v1/items/${ID}/audio`, [OWNER])
  );
  const head = answer.slice(0, answer.indexOf("\r\n\r\n"));
  assert.equal(
    head,
    answered(200, new Uint8Array(), "audio/wav")
      .replace("content-length: 0", `content-length: ${MAX_AUDIO}`)
      .slice(0, -4)
  );
  assert.equal(
    sha256(Buffer.from(answer.slice(head.length + 4), "latin1")),
    sha256(wav)
  );
});

test("limits: recording metadata of exactly 32 KiB decoded is read, one byte more is 400 (WIRE: limits)", async () => {
  const { itemHeader, port, close } = await startListener();
  onTestFinished(close);
  const wav = wavOf(8);
  const base = note({ audio: "wav", text: "" });
  const room = 32_768 - json(base).byteLength;
  const most = note({ audio: "wav", text: "a".repeat(room) });
  const over = { ...most, text: `${most.text}a` };
  assert.equal(json(most).byteLength, 32_768);
  assert.equal(
    await exchange(
      port,
      request(
        "PUT",
        `/v1/items/${ID}`,
        [
          OWNER,
          ["Content-Type", "audio/wav"],
          [itemHeader, metadata(over)],
          ["Content-Length", String(wav.byteLength)],
        ],
        wav
      )
    ),
    refused(400)
  );
  assert.equal(
    await exchange(port, putWav(itemHeader, most, wav)),
    answered(201, receipt(ID))
  );
});
