// The listener with keys, over the wire: beside the login alone, and with a key required.
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect } from "node:net";

import { Effect, Layer, Schema } from "effect";
import { testLayer } from "iii-effect";
import { deviceQueue } from "iii-effect-adapters/testing/device-notice";
import { onTestFinished, test } from "vitest";

import { fingerprint } from "../src/key-list.ts";
import { tellOfDevices } from "../src/key-notice.ts";
import { keyPlace } from "../src/key-place.ts";
import { makeKeys } from "../src/keys.ts";
import { ADDRESS, keyFile, keyList, makeDevice } from "./key-device.ts";
import { exchange, open, request } from "./wire-client.ts";
import {
  get,
  ID,
  metadata,
  note,
  OTHER_ID,
  OWNER,
  putText,
  putWav,
  wavOf,
} from "./wire-fixtures.ts";
import { startListener } from "./wire-harness.ts";

type Header = readonly [string, string];
type Device = ReturnType<typeof makeDevice>;

const Said = Schema.fromJsonString(
  Schema.Struct({
    bearer: Schema.optionalKey(Schema.String),
    code: Schema.optionalKey(Schema.String),
    ends_at: Schema.optionalKey(Schema.Int),
    nr: Schema.optionalKey(Schema.Int),
    random: Schema.optionalKey(Schema.String),
  })
);

/** An answer's status and, for a JSON object, what it says. */
const parts = (answer: string) => {
  const [head = "", said = ""] = answer.split("\r\n\r\n");
  return {
    said: said.startsWith("{") ? Schema.decodeUnknownSync(Said)(said) : {},
    status: Number(head.split(" ")[1]),
  };
};

const bearing = (bearer = ""): Header => ["Authorization", `Bearer ${bearer}`];
const history = (...headers: Header[]) => get("/v1/previews", headers);
const save = (id: string, ...headers: Header[]) =>
  putText(note({ id }), [...headers, ["Content-Type", "application/json"]]);

/** The device's tailnet address, as the proxy names it. */
const from = (address: string): Header => ["X-Forwarded-For", address];

const start = async (env: Record<string, string> = {}, file = keyFile()) => {
  const list = keyList(file);
  const place = Effect.runSync(
    keyPlace({ CAPTURE_KEY_ADDRESS: ADDRESS, CAPTURE_KEY_FILE: file, ...env })
  );
  assert.ok(place);
  const listener = await startListener({}, undefined, makeKeys(place, list));
  onTestFinished(listener.close);
  const send = async (bytes: Uint8Array) =>
    parts(await exchange(listener.port, bytes));
  const post = async (
    path: string,
    value: Schema.JsonObject,
    headers: readonly Header[] = [OWNER]
  ) => {
    const bytes = Buffer.from(JSON.stringify(value));
    const length: Header = ["Content-Length", String(bytes.length)];
    return await send(
      request("POST", `/v1/key/${path}`, [...headers, length], bytes)
    );
  };
  const value = async () => {
    const { said } = await post("value", {});
    return said.random ?? "";
  };
  const letIn = async (device: Device, reads = true) =>
    await post("code", {
      code: list.newCode(Date.now(), { reads }).code,
      proof: { ...device.signs("capture-pair", await value()) },
      says: "Phone",
    });
  const signIn = async (device: Device) =>
    await post("session", {
      proof: { ...device.signs("capture-connect", await value()) },
    });
  return {
    /** The header every request of `device` carries, once it signed in. */
    bearerOf: async (device: Device) => {
      const { said } = await signIn(device);
      return bearing(said.bearer);
    },
    letIn,
    list,
    listener,
    post,
    send,
    signIn,
    statusOf: async (bytes: Uint8Array) => {
      const { status } = await send(bytes);
      return status;
    },
    value,
  };
};

test("a device is let in with a code, signs in and uses its bearer beside the login alone", async () => {
  const { letIn, signIn, statusOf } = await start();
  const device = makeDevice();
  assert.deepEqual(await signIn(device), {
    said: { code: "NOT_LET_IN" },
    status: 401,
  });
  assert.deepEqual(await letIn(device), { said: { nr: 1 }, status: 200 });
  const { said, status } = await signIn(device);
  assert.equal(status, 200);
  assert.match(said.bearer ?? "", /^cap_[\w-]{43}$/u);
  const bearer = bearing(said.bearer);
  assert.equal(await statusOf(save(ID, OWNER, bearer)), 201);
  assert.equal(await statusOf(history(OWNER, bearer)), 200);
  // The login alone still works, and so does an older app's own token.
  assert.equal(await statusOf(history(OWNER)), 200);
  assert.equal(await statusOf(history(OWNER, bearing("mine"))), 200);
});

test("a key that only puts captures in reads none, its own included", async () => {
  const { bearerOf, letIn, send, statusOf } = await start();
  const [phone, sender] = [makeDevice(), makeDevice()];
  await letIn(phone);
  await letIn(sender, false);
  const puts = await bearerOf(sender);
  assert.equal(await statusOf(save(ID, OWNER, puts)), 201);
  assert.equal(await statusOf(save(ID, OWNER, puts)), 200);
  const digest = "0".repeat(64);
  const same = `/v1/items/${ID}/same/${digest}`;
  assert.equal(await statusOf(get(same, [OWNER, puts])), 200);
  const reads = await bearerOf(phone);
  for (const path of [
    "/v1/recent",
    "/v1/previews",
    "/v1/captures",
    "/v1/captures?q=same",
    `/v1/items/${ID}`,
    `/v1/items/${ID}/audio`,
    `/v1/items/${ID}/checksum`,
    `/v1/items/${ID}/pictures/${digest}`,
    `/v1/items/${ID}?x=/same/1`,
    "/v1/anything",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, so a failure names its path
    const refused = await send(get(path, [OWNER, puts]));
    assert.deepEqual(
      refused,
      { said: { code: "ONLY_PUTS_IN" }, status: 403 },
      path
    );
    // oxlint-disable-next-line no-await-in-loop -- as above
    assert.notEqual(await statusOf(get(path, [OWNER, reads])), 403, path);
  }
  const marks = request(
    "PUT",
    `/v1/items/${ID}/marks`,
    [OWNER, puts, ["Content-Length", "13"]],
    Buffer.from('{"marks":[1]}')
  );
  assert.equal(await statusOf(marks), 403);
});

test("a key never stands in for the login, and a bearer that isn't good is refused", async () => {
  const { bearerOf, letIn, post, send, statusOf } = await start();
  const device = makeDevice();
  await letIn(device);
  const bearer = await bearerOf(device);
  assert.equal(await statusOf(history(bearer)), 403);
  assert.equal(
    await statusOf(
      history(["Tailscale-User-Login", "other@example.com"], bearer)
    ),
    403
  );
  assert.deepEqual(await post("value", {}, []), { said: {}, status: 403 });
  const over = { said: { code: "SESSION_OVER" }, status: 401 };
  assert.deepEqual(
    [
      await send(history(OWNER, bearing("cap_x"))),
      await send(history(OWNER, [bearer[0], `${bearer[1]}x`])),
      await send(history(OWNER, bearer, bearer)),
      await send(history(OWNER, bearing("mine"), bearer)),
    ],
    [over, over, over, over]
  );
});

test("signing in takes a fresh proof for the right thing", async () => {
  const { letIn, list, post, value } = await start();
  const device = makeDevice();
  await letIn(device);
  const bad = { said: { code: "BAD_PROOF" }, status: 401 };
  const proof = { ...device.signs("capture-connect", await value()) };
  const first = await post("session", { proof });
  assert.equal(first.status, 200);
  assert.deepEqual(await post("session", { proof }), bad);
  const pairing = { ...device.signs("capture-pair", await value()) };
  assert.deepEqual(await post("session", { proof: pairing }), bad);

  const other = makeDevice();
  const { code } = list.newCode(Date.now());
  const connecting = { ...other.signs("capture-connect", await value()) };
  assert.deepEqual(
    await post("code", { code, proof: connecting, says: "Phone" }),
    bad
  );
  assert.deepEqual(
    await post("code", {
      code: "0000-0000-0000",
      proof: { ...other.signs("capture-pair", await value()) },
      says: "Phone",
    }),
    { said: { code: "UNKNOWN_CODE" }, status: 401 }
  );
  assert.deepEqual(list.standing(other.key), { is: "unknown" });
});

test("a request to sign in that is none is refused", async () => {
  const { post, statusOf, value } = await start();
  const proof = { ...makeDevice().signs("capture-pair", await value()) };
  const page: Header = ["Origin", "https://page.example.com"];
  const answers = [
    await post("session", {}),
    await post("session", { more: 1, proof }),
    await post("code", { code: "x", proof, says: "\u001B[2J" }),
    await post("session", { proof: "x".repeat(9000) }),
    await post("other", {}),
    await post("value", {}, [OWNER, page]),
  ];
  assert.deepEqual(
    answers.map(({ status }) => status),
    [400, 400, 400, 413, 404, 403]
  );
  assert.equal(await statusOf(get("/v1/key/value")), 404);
});

test("a device that is taken off is out at once, its running upload too", async () => {
  const { bearerOf, letIn, list, listener, send, signIn, statusOf } =
    await start();
  const device = makeDevice();
  await letIn(device);
  const bearer = await bearerOf(device);
  const wav = wavOf(1600);
  const upload = request(
    "PUT",
    `/v1/items/${ID}`,
    [
      OWNER,
      bearer,
      ["Content-Type", "audio/wav"],
      ["X-Flint-Item", metadata(note({ audio: "wav", text: "" }))],
      ["Content-Length", String(wav.length)],
    ],
    wav
  );
  const connection = await open(listener.port);
  onTestFinished(connection.close);
  connection.send(upload.subarray(0, -10));
  // It holds the only slot for uploads while it runs.
  const running = async (): Promise<void> => {
    if ((await statusOf(save(OTHER_ID, OWNER))) !== 503) {
      await running();
    }
  };
  await running();
  list.takeBack(1, Date.now());
  assert.deepEqual(await send(history(OWNER, bearer)), {
    said: { code: "SESSION_OVER" },
    status: 401,
  });
  await assert.rejects(connection.answer(), /closed/u);
  assert.equal(listener.records.has(ID), false);
  assert.deepEqual(await signIn(device), {
    said: { code: "TAKEN_BACK" },
    status: 401,
  });
  // The login alone names no device: until a key is required it goes on.
  assert.equal(await statusOf(history(OWNER)), 200);
});

test("with a key required the login alone is refused, except from the addresses named", async () => {
  const { bearerOf, letIn, send, statusOf } = await start({
    CAPTURE_KEY_EXEMPT: "192.0.2.7,2001:db8::7",
    CAPTURE_KEY_REQUIRED: "yes",
  });
  const needed = { said: { code: "KEY_NEEDED" }, status: 401 };
  assert.deepEqual(
    [
      await send(history(OWNER)),
      await send(save(ID, OWNER)),
      await send(history(OWNER, bearing("mine"))),
      await send(history(OWNER, from("192.0.2.8"))),
      await send(history(OWNER, from("192.0.2.7"), from("192.0.2.8"))),
      await send(history(OWNER, from("192.0.2.7, 192.0.2.8"))),
      await send(history(OWNER, from("x"))),
    ],
    Array.from({ length: 7 }, () => needed)
  );
  assert.equal(await statusOf(history(OWNER, from("192.0.2.7"))), 200);
  assert.equal(await statusOf(history(OWNER, from("2001:db8::7"))), 200);
  assert.equal(await statusOf(history(from("192.0.2.7"))), 403);
  const device = makeDevice();
  await letIn(device);
  const bearer = await bearerOf(device);
  assert.equal(await statusOf(history(OWNER, bearer)), 200);
});

test("one code asked for twice at once lets one device in, and only from its address", async () => {
  const { list, post, value } = await start();
  const { code } = list.newCode(Date.now(), {
    machines: ["192.0.2.7"],
  });
  const asking = async (address: string) =>
    await post(
      "code",
      {
        code,
        proof: { ...makeDevice().signs("capture-pair", await value()) },
        says: "Phone",
      },
      [OWNER, from(address)]
    );
  assert.deepEqual(await asking("192.0.2.8"), {
    said: { code: "UNKNOWN_CODE" },
    status: 401,
  });
  const both = await Promise.all([asking("192.0.2.7"), asking("192.0.2.7")]);
  assert.deepEqual(
    both.map(({ status }) => status).toSorted((a, b) => a - b),
    [200, 401]
  );
  assert.equal(list.devices().length, 1);
});

test("a device that is taken off gets no more of a running download", async () => {
  const { bearerOf, letIn, list, listener, statusOf } = await start();
  const device = makeDevice();
  await letIn(device);
  const bearer = await bearerOf(device);
  const item = note({ audio: "wav", text: "" });
  const kept = putWav("X-Flint-Item", item, wavOf(8_000_000));
  assert.equal(await statusOf(kept), 201);
  const ended = Promise.withResolvers<boolean>();
  listener.server.once("request", (_request, response) => {
    response.once("close", () => {
      ended.resolve(response.writableFinished);
    });
  });
  const socket = connect(listener.port, "127.0.0.1");
  onTestFinished(() => {
    socket.destroy();
  });
  socket.write(get(`/v1/items/${ID}/audio`, [OWNER, bearer]));
  // The answer has begun, and nobody reads on.
  await once(socket, "readable");
  list.takeBack(1, Date.now());
  assert.equal(await ended.promise, false);
});

test("the person is told of a new device once, also when that works only later", async () => {
  const { layer, queue } = deviceQueue();
  const list = keyList();
  const { key } = makeDevice();
  const { code } = list.newCode(1);
  list.letIn({ code, from: undefined, key, says: "Phone" }, 1);
  const tell = async () => {
    await Effect.runPromise(
      tellOfDevices(list).pipe(
        Effect.provide(
          layer.pipe(Layer.provideMerge(testLayer({ name: "capture" })))
        )
      )
    );
  };
  queue.device = false;
  await tell();
  queue.device = true;
  queue.answer = "OutboxUnavailable";
  await tell();
  assert.equal(list.untold().length, 1);
  queue.answer = "accepted";
  await tell();
  await tell();
  assert.equal(queue.handed.length, 2);
  assert.match(queue.handed[1]?.body ?? "", /^"Phone" has a key to put/u);
  assert.ok((queue.handed[1]?.body ?? "").includes(fingerprint(key)));
  assert.equal(queue.handed[0]?.deliveryId, queue.handed[1]?.deliveryId);
  // That it may read from now on is news.
  const more = list.newCode(2, { reads: true });
  list.letIn({ code: more.code, from: undefined, key, says: "Phone" }, 2);
  await tell();
  assert.equal(queue.handed.length, 3);
  assert.match(queue.handed[2]?.body ?? "", /^"Phone" has a key to read/u);
  assert.notEqual(queue.handed[2]?.deliveryId, queue.handed[1]?.deliveryId);
});

test("after a restart the device is still on the list and signs in again", async () => {
  const file = keyFile();
  const before = await start({}, file);
  const device = makeDevice();
  await before.letIn(device);
  const bearer = await before.bearerOf(device);
  const after = await start({}, file);
  assert.equal(await after.statusOf(history(OWNER, bearer)), 401);
  const { status } = await after.signIn(device);
  assert.equal(status, 200);
});

test("a list that can't be read refuses keys for now and leaves the login alone", async () => {
  const { bearerOf, letIn, list, statusOf } = await start();
  const device = makeDevice();
  await letIn(device);
  const bearer = await bearerOf(device);
  list.close();
  assert.equal(await statusOf(history(OWNER, bearer)), 503);
  assert.equal(await statusOf(history(OWNER)), 200);
});

test("without keys the requests don't exist, and a bearer says nothing", async () => {
  const listener = await startListener();
  onTestFinished(listener.close);
  const asked = request(
    "POST",
    "/v1/key/value",
    [OWNER, ["Content-Length", "2"]],
    Buffer.from("{}")
  );
  const answers = [
    parts(await exchange(listener.port, asked)),
    parts(await exchange(listener.port, history(OWNER, bearing("cap_x")))),
  ];
  assert.deepEqual(
    answers.map(({ status }) => status),
    [404, 200]
  );
});
