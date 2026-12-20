// The device listener's wire, byte for byte, as WIRE.md writes it down. Each test names the
// WIRE.md item it holds.
import assert from "node:assert/strict";
import { constants } from "node:buffer";
import { once } from "node:events";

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
import { LOGIN, startListener } from "./wire-harness.ts";

const listener = async () => {
  const started = await startListener();
  onTestFinished(started.close);
  return started;
};

test("identity: only one Tailscale-User-Login equal to the login, any case, gets past 403 (WIRE: identity)", async () => {
  const { port } = await listener();
  const cases: readonly [readonly (readonly [string, string])[], string][] = [
    [[], refused(403)],
    [[["Tailscale-User-Login", "other@example.com"]], refused(403)],
    [[["Tailscale-User-Login", ""]], refused(403)],
    [[OWNER, OWNER], refused(403)],
    [
      [["tailscale-user-login", ` ${LOGIN.toUpperCase()} `]],
      answered(200, json([])),
    ],
    [[["Tailscale-User-Login", LOGIN]], answered(200, json([]))],
  ];
  assert.deepEqual(
    await exchangeEach(
      port,
      cases.map(([headers]) => request("GET", "/v1/recent", headers))
    ),
    cases.map(([, expected]) => expected)
  );
  // Identity is checked before the route: an unknown path without it is 403, not 404.
  assert.equal(await exchange(port, get("/nothing", [])), refused(403));
});

test("routes: unknown paths and unsupported methods return 404 (WIRE: routes)", async () => {
  const { port } = await listener();
  const paths = [
    ["GET", "/v1/previews?limit=1"],
    ["GET", `/v1/items/${ID}/`],
    ["PUT", `/v1/items/${ID}/audio`],
    ["POST", "/v1/recent"],
    ["PUT", "/v1/recent"],
    ["GET", "/v1/recent?limit=1"],
    ["GET", "/v1/recent/"],
    ["GET", `/v1/items/${ID.toUpperCase()}/audio`],
    ["GET", `/v1/items/${ID}/audio/`],
    ["GET", "/v1/items/not-an-id/audio"],
    ["GET", "/recent"],
    ["GET", "/"],
    ["DELETE", `/v1/items/${ID}`],
  ];
  assert.deepEqual(
    await exchangeEach(
      port,
      paths.map(([method = "", path = ""]) => request(method, path, [OWNER]))
    ),
    paths.map(() => refused(404))
  );
});

test("text: created, an identical retry, a changed retry (WIRE: PUT text, status codes)", async () => {
  const { port } = await listener();
  assert.equal(
    await exchange(port, putText(note())),
    answered(201, receipt(ID))
  );
  assert.equal(
    await exchange(port, putText(note())),
    answered(200, receipt(ID))
  );
  assert.equal(
    await exchange(port, putText(note({ text: "replacement" }))),
    refused(409)
  );
  assert.equal(
    await exchange(port, putText(note({ createdAt: 2 }))),
    refused(409)
  );
  // A charset parameter and any case of the type are the same type.
  assert.equal(
    await exchange(
      port,
      putText(note({ id: OTHER_ID }), [
        OWNER,
        ["Content-Type", "Application/JSON; charset=utf-8"],
      ])
    ),
    answered(201, receipt(OTHER_ID))
  );
  assert.equal(
    await exchange(port, get("/v1/recent")),
    // Newest first; the same createdAt is ordered by id.
    answered(200, json([note({ id: OTHER_ID }), note()]))
  );
});

test("text: every refusal before storage is 400 (WIRE: PUT text, request shape)", async () => {
  const { itemHeader, port, storage } = await listener();
  const jsonType: readonly [string, string] = [
    "Content-Type",
    "application/json",
  ];
  const raw = (text: string) =>
    request(
      "PUT",
      `/v1/items/${ID}`,
      [OWNER, jsonType, ["Content-Length", String(Buffer.byteLength(text))]],
      Buffer.from(text, "utf-8")
    );
  const cases = [
    putText(note({ text: " \n" })),
    putText(note({ text: "" })),
    putText(note(), undefined, `/v1/items/${OTHER_ID}`),
    putText(note({ audio: "wav" })),
    putText(note({ id: ID.toUpperCase() }), undefined, `/v1/items/${ID}`),
    putText(note({ createdAt: 0 })),
    putText(note({ createdAt: 1.5 })),
    putText(note({ createdAt: 8_640_000_000_000_001 })),
    putText(note(), [OWNER, ["Content-Type", "text/plain"]]),
    putText(note(), [OWNER]),
    putText(note(), [OWNER, jsonType, [itemHeader, metadata(note())]]),
    raw(JSON.stringify({ ...note(), extra: 1 })),
    raw(JSON.stringify({ ...note(), source: "web" })),
    raw("not json"),
    raw(JSON.stringify([note()])),
    request("PUT", `/v1/items/${ID}`, [
      OWNER,
      jsonType,
      ["Content-Length", "0"],
    ]),
    request(
      "PUT",
      `/v1/items/${ID}`,
      [OWNER, jsonType, ["Transfer-Encoding", "chunked"]],
      Buffer.from("2\r\n{}\r\n0\r\n\r\n")
    ),
    Buffer.concat([
      Buffer.from(
        `PUT /v1/items/${ID} HTTP/1.1\r\nHost: 127.0.0.1\r\nTailscale-User-Login: ${LOGIN}\r\nContent-Type: application/json\r\nContent-Length: 3\r\n\r\n`
      ),
      Buffer.from([0x22, 0xc3, 0x22]),
    ]),
  ];
  assert.deepEqual(
    await exchangeEach(port, cases),
    cases.map(() => refused(400))
  );
  assert.equal(storage.objects.size, 0);
});

test("routes: previews clip text, detail and legacy history keep it whole (WIRE: routes)", async () => {
  const { port } = await listener();
  const path = `/v1/items/${ID}`;
  assert.equal(await exchange(port, get(path)), refused(404));
  const title = "First line";
  const item = note({
    source: "windows",
    text: `${title}\n${"x".repeat(300)}`,
  });
  assert.equal(await exchange(port, putText(item)), answered(201, receipt(ID)));
  const preview = {
    ...item,
    text: item.text.slice(0, 280),
    title,
    truncated: true,
  };
  assert.equal(
    await exchange(port, get("/v1/previews")),
    answered(200, json([preview]))
  );
  assert.equal(
    await exchange(port, get(path)),
    answered(200, json({ ...item, title }))
  );
  assert.equal(
    await exchange(port, get("/v1/recent")),
    answered(200, json([item]))
  );
});

test("limits: text and escaped JSON can exceed 1 and 6 MiB respectively (WIRE: limits)", async () => {
  const { port } = await listener();
  // One byte of text takes six in JSON. Cross both former limits in one request.
  const item = note({ text: "\u0001".repeat(1024 * 1024 + 1024) });
  assert.equal(await exchange(port, putText(item)), answered(201, receipt(ID)));
  assert.equal(
    await exchange(
      port,
      request("PUT", `/v1/items/${OTHER_ID}`, [
        OWNER,
        ["Content-Type", "application/json"],
        ["Content-Length", String(constants.MAX_STRING_LENGTH + 1)],
      ])
    ),
    refused(413)
  );
});

test("busy: an unfinished PUT blocks only another upload (WIRE: status codes)", async () => {
  const { itemHeader, port, server } = await listener();
  const item = note({ audio: "wav", text: "" });
  const whole = putWav(itemHeader, item, wavOf(800));
  const first = await open(port);
  onTestFinished(first.close);
  const started = once(server, "request");
  first.send(whole.subarray(0, -10));
  await started;
  assert.equal(
    await exchange(port, putText(note({ id: OTHER_ID }))),
    refused(503)
  );
  assert.equal(
    await exchange(port, get("/v1/recent")),
    answered(200, json([]))
  );
  first.send(whole.subarray(-10));
  assert.equal(await first.answer(), answered(201, receipt(ID)));
  assert.equal(
    await exchange(port, get("/v1/recent")),
    answered(200, json([item]))
  );
});

test("unavailable: storage refusing a write or serving other bytes is 503 (WIRE: status codes)", async () => {
  const { port, storage } = await listener();
  storage.failing.puts = true;
  assert.equal(await exchange(port, putText(note())), refused(503));
  storage.failing.puts = false;
  assert.equal(
    await exchange(port, putText(note())),
    answered(201, receipt(ID))
  );
  for (const key of storage.objects.keys()) {
    storage.objects.set(key, Buffer.from("tampered"));
  }
  assert.equal(await exchange(port, get("/v1/recent")), refused(503));
  // A retry is answered from the index, so it still confirms while the contents are damaged.
  assert.equal(
    await exchange(port, putText(note())),
    answered(200, receipt(ID))
  );
});

test("keep-alive: a connection serves the next request after a success (WIRE: response headers)", async () => {
  const { port } = await listener();
  const connection = await open(port);
  onTestFinished(connection.close);
  connection.send(get("/v1/recent"));
  assert.equal(await connection.answer(), answered(200, json([])));
  connection.send(putText(note()));
  assert.equal(await connection.answer(), answered(201, receipt(ID)));
});

test("server limits: 64 KiB of headers, ten minutes per request (WIRE: limits)", async () => {
  const { port, server } = await listener();
  assert.equal(server.requestTimeout, 600_000);
  // Node's default is 16 KiB; 60 000 bytes of headers pass, 70 000 are Node's own 431.
  assert.equal(
    await exchange(
      port,
      request("GET", "/v1/recent", [OWNER, ["X-Padding", "a".repeat(60_000)]])
    ),
    answered(200, json([]))
  );
  assert.equal(
    await exchange(
      port,
      request("GET", "/v1/recent", [OWNER, ["X-Padding", "a".repeat(70_000)]])
    ),
    "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n"
  );
});
