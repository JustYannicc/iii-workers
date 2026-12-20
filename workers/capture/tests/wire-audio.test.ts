// The device listener's wire, byte for byte, as WIRE.md writes it down. Each test names the
// WIRE.md item it holds.
import assert from "node:assert/strict";

import { onTestFinished, test } from "vitest";

import { exchange, exchangeEach, open, request } from "./wire-client.ts";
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

const TRAILING_PADDING = /[=]+$/u;

const listener = async () => {
  const started = await startListener();
  onTestFinished(started.close);
  return started;
};

test("recording: created, retried, changed, read back (WIRE: PUT audio, GET audio)", async () => {
  const { itemHeader, port } = await listener();
  const item = note({ audio: "wav", text: "" });
  const wav = wavOf(800);
  assert.equal(
    await exchange(port, putWav(itemHeader, item, wav)),
    answered(201, receipt(ID))
  );
  assert.equal(
    await exchange(port, putWav(itemHeader, item, wav)),
    answered(200, receipt(ID))
  );
  assert.equal(
    await exchange(port, putWav(itemHeader, item, wavOf(800, 2))),
    refused(409)
  );
  assert.equal(
    await exchange(port, get(`/v1/items/${ID}/audio`)),
    answered(200, wav, "audio/wav")
  );
  // Text alongside a recording is kept and read back with it.
  const spoken = note({ audio: "wav", id: OTHER_ID, text: "said aloud" });
  const stereo = wavOf(10, 3, 48_000, 2);
  assert.equal(
    await exchange(port, putWav(itemHeader, spoken, stereo)),
    answered(201, receipt(OTHER_ID))
  );
  assert.equal(
    await exchange(port, get("/v1/recent")),
    answered(200, json([spoken, item]))
  );
  assert.equal(
    await exchange(port, get(`/v1/items/${OTHER_ID}/audio`)),
    answered(200, stereo, "audio/wav")
  );
});

test("recording: every refusal before storage is 400 or 413 (WIRE: PUT audio, limits)", async () => {
  const { itemHeader, port, storage } = await listener();
  const item = note({ audio: "wav", text: "" });
  const wav = wavOf(8);
  const odd = wavOf(8);
  odd.writeUInt32LE(3, 40);
  const withHeader = (value: string, type = "audio/wav") =>
    request(
      "PUT",
      `/v1/items/${ID}`,
      [
        OWNER,
        ["Content-Type", type],
        [itemHeader, value],
        ["Content-Length", String(wav.byteLength)],
      ],
      wav
    );
  const big = Buffer.from(
    JSON.stringify({ ...item, text: "a".repeat(32_700) })
  ).toString("base64");
  const cases: [Buffer, string][] = [
    [putWav(itemHeader, note({ audio: "", text: "x" }), wav), refused(400)],
    [
      request(
        "PUT",
        `/v1/items/${ID}`,
        [
          OWNER,
          ["Content-Type", "audio/wav"],
          [
            itemHeader,
            metadata(note({ audio: "wav", id: OTHER_ID, text: "" })),
          ],
          ["Content-Length", String(wav.byteLength)],
        ],
        wav
      ),
      refused(400),
    ],
    [putWav(itemHeader, item, odd), refused(400)],
    [putWav(itemHeader, item, wav.subarray(0, 45)), refused(400)],
    [putWav(itemHeader, item, wavOf(8, 1, 7999)), refused(400)],
    [
      putWav(
        itemHeader,
        item,
        Buffer.from("not a wav at all, not at all!!!!!!!!!!!!!!!!!!")
      ),
      refused(400),
    ],
    [withHeader(metadata(item).replace(TRAILING_PADDING, "")), refused(400)],
    [withHeader("%%%"), refused(400)],
    [withHeader(big), refused(400)],
    [withHeader(`${metadata(item)}, ${metadata(item)}`), refused(400)],
    [withHeader(metadata(item), "audio/x-wav"), refused(400)],
    [
      request(
        "PUT",
        `/v1/items/${ID}`,
        [
          OWNER,
          ["Content-Type", "audio/wav"],
          ["Content-Length", String(wav.byteLength)],
        ],
        wav
      ),
      refused(400),
    ],
    [
      request("PUT", `/v1/items/${ID}`, [
        OWNER,
        ["Content-Type", "audio/wav"],
        [itemHeader, metadata(item)],
        ["Content-Length", String(256 * 1024 * 1024 + 1)],
      ]),
      refused(413),
    ],
  ];
  assert.deepEqual(
    await exchangeEach(
      port,
      cases.map(([bytes]) => bytes)
    ),
    cases.map(([, expected]) => expected)
  );
  assert.equal(storage.objects.size, 0);
});

test("recording: a body cut short by the client is Node's own 400 (WIRE: PUT audio)", async () => {
  const { itemHeader, port, storage } = await listener();
  const item = note({ audio: "wav", text: "" });
  const wav = wavOf(800);
  const connection = await open(port);
  onTestFinished(connection.close);
  const whole = putWav(itemHeader, item, wav);
  connection.send(whole.subarray(0, -100));
  connection.socket.end();
  // Node's parser answers the early end itself, before the listener sees the request fail.
  assert.equal(
    await connection.answer(),
    "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"
  );
  assert.equal(
    [...storage.objects.keys()].filter((key) => key.startsWith("captures/"))
      .length,
    0
  );
});

test("audio: a capture without a recording and an unknown id are 404 (WIRE: GET audio)", async () => {
  const { port } = await listener();
  assert.equal(
    await exchange(port, get(`/v1/items/${ID}/audio`)),
    refused(404)
  );
  assert.equal(
    await exchange(port, putText(note())),
    answered(201, receipt(ID))
  );
  assert.equal(
    await exchange(port, get(`/v1/items/${ID}/audio`)),
    refused(404)
  );
});
