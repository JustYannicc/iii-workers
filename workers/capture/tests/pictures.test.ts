// A capture with a picture: one request holds all of it, or none of it is kept.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Schema } from "effect";
import { onTestFinished, test } from "vitest";

import { keysOf } from "../src/store-record.ts";
import { maxPicture } from "../src/validation.ts";
import { exchange, request } from "./wire-client.ts";
import { ID, OTHER_ID, OWNER, wavOf } from "./wire-fixtures.ts";
import { LOGIN, startListener } from "./wire-harness.ts";

const PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.alloc(3000, 5),
]);
const JPEG = Buffer.concat([
  Buffer.from("ffd8ff", "hex"),
  Buffer.alloc(900, 6),
]);
const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const described = (bytes: Buffer, type = "image/png") => ({
  bytes: bytes.length,
  sha256: sha256(bytes),
  type,
});

const Row = Schema.Struct({
  id: Schema.String,
  pictureCount: Schema.optionalKey(Schema.Int),
  text: Schema.String,
  title: Schema.String,
});
const Page = Schema.Struct({ items: Schema.Array(Row) });

interface Sent {
  readonly audio?: Buffer;
  readonly id?: string;
  /** What follows the item, when it isn't the picture and the recording. */
  readonly parts?: readonly Buffer[];
  readonly picture?: Buffer;
  readonly pictures?: unknown;
  readonly quote?: string;
  readonly text?: string;
}

const start = async (maxStoredMib?: number) => {
  const listener = await startListener({}, maxStoredMib);
  onTestFinished(listener.close);
  const ask = async (
    path: string,
    method = "GET",
    body: string | Uint8Array<ArrayBuffer> | null = null,
    headers: Record<string, string> = {}
  ) =>
    await fetch(`http://127.0.0.1:${listener.port}/v1/${path}`, {
      body,
      headers: { "Tailscale-User-Login": LOGIN, ...headers },
      method,
    });
  const send = async (sent: Sent, itemBytes?: string) => {
    const { audio, id = ID, picture = PNG, quote, text = "This one" } = sent;
    const { pictures = [described(picture)] } = sent;
    const item = Buffer.from(
      JSON.stringify({
        audio: audio === undefined ? "" : "wav",
        createdAt: 1_700_000_000_000,
        id,
        pictures,
        quote,
        source: "mac",
        text,
      })
    );
    const parts = sent.parts ?? [
      picture,
      ...(audio === undefined ? [] : [audio]),
    ];
    const answer = await ask(
      `items/${id}`,
      "PUT",
      new Uint8Array(Buffer.concat([item, ...parts])),
      {
        "Content-Type": "application/vnd.iii.capture",
        "X-Capture-Item-Bytes": itemBytes ?? String(item.length),
      }
    );
    return answer.status;
  };
  return { ask, listener, objects: listener.storage.objects, send };
};

/** Sends only the item of a capture at `path`, and reads what the server says to that already. */
const begin = async (
  port: number,
  path: string,
  id: string,
  picture: Buffer
) => {
  const item = Buffer.from(
    JSON.stringify({
      audio: "",
      createdAt: 1,
      id,
      pictures: [described(picture)],
      source: "mac",
      text: "",
    })
  );
  return await exchange(
    port,
    request(
      "PUT",
      `/v1/items/${path}`,
      [
        OWNER,
        ["Content-Type", "application/vnd.iii.capture"],
        ["X-Capture-Item-Bytes", String(item.length)],
        ["Content-Length", String(item.length + picture.length)],
      ],
      item
    )
  );
};

const digestOf = (text: string, picture: Buffer, more: Partial<Sent> = {}) =>
  sha256(
    [
      "iii capture 1",
      ID,
      "1700000000000",
      "mac",
      sha256(text),
      more.quote === undefined ? "-" : sha256(more.quote),
      more.audio === undefined ? "-" : sha256(more.audio),
      `picture ${sha256(picture)}`,
    ].join("\n")
  );

test("text, marked text, a picture and a recording arrive in one request and come back whole", async () => {
  const { ask, objects, send } = await start();
  const sent = { audio: wavOf(50_000), quote: "Theirs" };
  assert.equal(await send(sent), 201);
  assert.equal(await send(sent), 200);
  assert.equal(objects.size, 4);
  const answer = await ask(`items/${ID}`);
  const detail = Schema.decodeUnknownSync(
    Schema.Struct({ pictures: Schema.Unknown, quote: Schema.String })
  )(await answer.json());
  assert.deepEqual(detail, { pictures: [described(PNG)], quote: "Theirs" });
  const picture = await ask(`items/${ID}/pictures/${sha256(PNG)}`);
  assert.equal(picture.headers.get("content-type"), "image/png");
  assert.equal(picture.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()), PNG);
  const audio = await ask(`items/${ID}/audio`);
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), sent.audio);
  const same = await ask(`items/${ID}/same/${digestOf("This one", PNG, sent)}`);
  assert.deepEqual(await same.json(), { same: true });
});

test("a picture alone is a capture, and lists say only that it is there", async () => {
  const { ask, send } = await start();
  const jpeg = { picture: JPEG, pictures: [described(JPEG, "image/jpeg")] };
  assert.equal(await send({ ...jpeg, text: "" }), 201);
  const answer = await ask("captures");
  const text = await answer.text();
  assert.deepEqual(Schema.decodeUnknownSync(Page)(JSON.parse(text)).items, [
    { id: ID, pictureCount: 1, text: "…", title: "Picture" },
  ]);
  assert.ok(!text.includes(sha256(JPEG)));
  const older = await ask("recent");
  const listed = await older.text();
  assert.ok(!listed.includes("picture"));
});

test("the picture belongs to the original: another one is a conflict", async () => {
  const { ask, objects, send } = await start();
  assert.equal(await send({}), 201);
  const other = Buffer.concat([PNG, Buffer.from("x")]);
  assert.equal(await send({ picture: other }), 409);
  assert.equal(objects.size, 2);
  const unknown = await ask(`items/${ID}/pictures/${sha256(other)}`);
  assert.equal(unknown.status, 404);
  const elsewhere = await ask(`items/${OTHER_ID}/pictures/${sha256(PNG)}`);
  assert.equal(elsewhere.status, 404);
  const same = await ask(`items/${ID}/same/${digestOf("This one", other)}`);
  assert.deepEqual(await same.json(), { same: false });
});

test("whatever isn't whole and as described is refused and leaves nothing behind", async () => {
  const { listener, objects, send } = await start();
  const wrong: readonly Sent[] = [
    { parts: [PNG.subarray(0, -1)] },
    { parts: [PNG, Buffer.from("more")] },
    { parts: [] },
    { parts: [Buffer.alloc(PNG.length, 1)] },
    { pictures: [described(PNG, "image/jpeg")] },
    { pictures: [described(PNG, "image/svg+xml")] },
    { picture: Buffer.from("<svg/>") },
    { pictures: [{ ...described(PNG), sha256: sha256("other") }] },
    { pictures: [{ ...described(PNG), sha256: "../../x" }] },
    { pictures: [{ ...described(PNG), bytes: -1 }] },
    { pictures: [], parts: [] },
    { pictures: [described(PNG), described(PNG)], parts: [PNG, PNG] },
    { audio: wavOf(100), parts: [PNG] },
    { audio: Buffer.from("no recording at all, but long enough for one") },
  ];
  for (const [at, sent] of wrong.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, so a failure names its case
    assert.equal(await send(sent), 400, `case ${at}`);
  }
  for (const length of ["0", "-1", "x", "4000"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, so a failure names its case
    assert.equal(await send({}, length), 400, length);
  }
  assert.equal(await send({}, String(4 * 1024 * 1024 + 1)), 413);
  // Refused before it was all sent, so the answer is read off the socket itself.
  const large = Buffer.concat([PNG, Buffer.alloc(maxPicture)]);
  const tooLarge = await begin(listener.port, ID, ID, large);
  assert.match(tooLarge, /^HTTP\/1\.1 413 /u);
  const elsewhere = await begin(listener.port, OTHER_ID, ID, PNG);
  assert.match(elsewhere, /^HTTP\/1\.1 400 /u);
  assert.equal(listener.records.size, 0);
  assert.equal(objects.size, 0);
  assert.equal(await send({ picture: large.subarray(0, maxPicture) }), 201);
});

test("pictures count towards the space there is, which is checked before one is read", async () => {
  const { listener, objects, send } = await start(1);
  const most = Buffer.concat([PNG, Buffer.alloc(700_000)]);
  assert.equal(await send({ picture: most }), 201);
  const answer = await begin(listener.port, OTHER_ID, OTHER_ID, most);
  assert.match(answer, /^HTTP\/1\.1 503 /u);
  const kept = listener.records.get(ID);
  assert.ok(kept !== undefined);
  assert.deepEqual(keysOf(kept).toSorted(), [...objects.keys()].toSorted());
});

test("a picture that storage lost is never a yes, and sending again brings it back", async () => {
  const { ask, objects, send } = await start();
  await send({});
  const key = [...objects.keys()].find((name) => name.includes("/picture-"));
  assert.ok(key !== undefined);
  const question = `items/${ID}/same/${digestOf("This one", PNG)}`;
  objects.delete(key);
  const lost = await ask(question);
  assert.equal(lost.status, 503);
  assert.equal(await send({}), 200);
  assert.deepEqual(objects.get(key), PNG);
  const again = await ask(question);
  assert.deepEqual(await again.json(), { same: true });
});

test("the two older ways take no picture, and a capture without one may come whole", async () => {
  const { ask, send } = await start();
  const item = {
    audio: "",
    createdAt: 1,
    id: ID,
    pictures: [described(PNG)],
    source: "mac",
    text: "a",
  };
  const older = await ask(`items/${ID}`, "PUT", JSON.stringify(item), {
    "Content-Type": "application/json",
  });
  assert.equal(older.status, 400);
  // More text than a recording's header could hold.
  const long = { audio: wavOf(100), text: "long ".repeat(20_000) };
  assert.equal(await send({ ...long, pictures: null, parts: [] }), 400);
  const whole = Buffer.from(
    JSON.stringify({
      ...item,
      audio: "wav",
      pictures: undefined,
      text: long.text,
    })
  );
  const answer = await ask(
    `items/${ID}`,
    "PUT",
    new Uint8Array(Buffer.concat([whole, long.audio])),
    {
      "Content-Type": "application/vnd.iii.capture",
      "X-Capture-Item-Bytes": String(whole.length),
    }
  );
  assert.equal(answer.status, 201);
});
