// Text marked in another app: a part of the original, kept and shown apart from the person's own
// words. And the question whether the server still has exactly what was sent.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Schema } from "effect";
import { onTestFinished, test } from "vitest";

import { maxQuote } from "../src/validation.ts";
import { ID, OTHER_ID, wavOf } from "./wire-fixtures.ts";
import { LOGIN, startListener } from "./wire-harness.ts";

const QUOTE = "Cabins open for booking on 12 January.";
const Row = Schema.Struct({
  id: Schema.String,
  quote: Schema.optionalKey(Schema.String),
  text: Schema.String,
  title: Schema.String,
});
const Page = Schema.Struct({ items: Schema.Array(Row) });

interface Sent {
  readonly audio?: Buffer;
  readonly id?: string;
  readonly quote?: unknown;
  readonly text?: string;
}

const start = async () => {
  const listener = await startListener();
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
  return {
    ask,
    listener,
    row: async (query = "") => {
      const answer = await ask(`captures${query}`);
      const { items } = Schema.decodeUnknownSync(Page)(await answer.json());
      return items;
    },
    same: async (digest: string, id = ID) => {
      const answer = await ask(`items/${id}/same/${digest}`);
      return { said: await answer.json(), status: answer.status };
    },
    send: async ({ audio, id = ID, quote, text = "Book this" }: Sent) => {
      // A field that is undefined isn't written.
      const item = JSON.stringify({
        audio: audio === undefined ? "" : "wav",
        createdAt: 1_700_000_000_000,
        id,
        quote,
        source: "mac",
        text,
      });
      const { status } =
        audio === undefined
          ? await ask(`items/${id}`, "PUT", item, {
              "Content-Type": "application/json",
            })
          : await ask(`items/${id}`, "PUT", new Uint8Array(audio), {
              "Content-Type": "audio/wav",
              "X-Flint-Item": Buffer.from(item).toString("base64"),
            });
      return status;
    },
  };
};

const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
/** As WIRE.md says an app computes it. */
const digestOf = (text: string, quote?: string, audio?: Uint8Array, id = ID) =>
  sha256(
    [
      "iii capture 1",
      id,
      "1700000000000",
      "mac",
      sha256(text),
      quote === undefined ? "-" : sha256(quote),
      audio === undefined ? "-" : sha256(audio),
    ].join("\n")
  );

test("marked text is kept beside the person's words and never among them", async () => {
  const { ask, row, send } = await start();
  assert.equal(await send({ quote: QUOTE }), 201);
  assert.equal(await send({ quote: QUOTE }), 200);
  const detail = await ask(`items/${ID}`);
  assert.deepEqual(await detail.json(), {
    audio: "",
    createdAt: 1_700_000_000_000,
    id: ID,
    quote: QUOTE,
    source: "mac",
    text: "Book this",
    title: "Book this",
  });
  const expected = {
    id: ID,
    quote: QUOTE,
    text: "Book this",
    title: "Book this",
  };
  assert.deepEqual(await row(), [expected]);
  // Found by a word of the marked text, or by one of each, and still told apart.
  assert.deepEqual(await row("?q=cabins"), [expected]);
  assert.deepEqual(await row("?q=cabins%20book"), [expected]);
  // The list for older apps has its five fields and none of the marked text.
  const recent = await ask("recent");
  const listed = await recent.text();
  assert.ok(!listed.includes("Cabins"));
});

test("marked text is part of the original: another one is a conflict", async () => {
  const { send } = await start();
  assert.equal(await send({ quote: QUOTE }), 201);
  assert.equal(await send({ quote: "Other words" }), 409);
  assert.equal(await send({}), 409);
  assert.equal(await send({ id: OTHER_ID }), 201);
  assert.equal(await send({ id: OTHER_ID, quote: QUOTE }), 409);
});

test("marked text alone is a capture, and never lends it a title", async () => {
  const { row, send } = await start();
  assert.equal(await send({ quote: QUOTE, text: "" }), 201);
  assert.deepEqual(await row(), [
    { id: ID, quote: QUOTE, text: "…", title: "Marked text" },
  ]);
});

test("marked text that is blank, too long or no text is refused", async () => {
  const { send } = await start();
  for (const quote of ["", " \n", 1, null, "x".repeat(maxQuote + 1)]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, so a failure names its case
    assert.equal(await send({ quote }), 400);
  }
  assert.equal(await send({ quote: "x".repeat(maxQuote) }), 201);
});

test("same: yes only for exactly what was sent, whatever it was sent with", async () => {
  const { same, send } = await start();
  const audio = wavOf(1600);
  await send({ audio, quote: QUOTE });
  await send({ id: OTHER_ID, text: "\uFEFFtext" });
  const yes = { said: { same: true }, status: 200 };
  const no = { said: { same: false }, status: 200 };
  assert.deepEqual(await same(digestOf("Book this", QUOTE, audio)), yes);
  assert.deepEqual(
    await same(
      digestOf("\uFEFFtext", undefined, undefined, OTHER_ID),
      OTHER_ID
    ),
    yes
  );
  assert.deepEqual(
    [
      await same(digestOf("Book that", QUOTE, audio)),
      await same(digestOf("Book this", "Other words", audio)),
      await same(digestOf("Book this", undefined, audio)),
      await same(digestOf("Book this", QUOTE)),
      await same(digestOf("Book this", QUOTE, audio), OTHER_ID),
      // An unknown capture says no more than a different one.
      await same(digestOf("a"), "0b9e3c64-6a4f-4c8e-9a51-1f1f3f2d7c11"),
    ],
    Array.from({ length: 6 }, () => no)
  );
});

test("same: contents that storage lost or damaged are never a yes, and a retry mends them", async () => {
  const { listener, same, send } = await start();
  const audio = wavOf(1600);
  const sent = { audio, quote: QUOTE };
  await send(sent);
  const digest = digestOf("Book this", QUOTE, audio);
  const { objects } = listener.storage;
  const kept = new Map(objects);
  for (const [key, bytes] of kept) {
    objects.delete(key);
    // oxlint-disable-next-line no-await-in-loop -- one part at a time
    const lost = await same(digest);
    objects.set(key, Buffer.alloc(bytes.length, 7));
    // oxlint-disable-next-line no-await-in-loop -- one part at a time
    const damaged = await same(digest);
    assert.deepEqual([lost.status, damaged.status], [503, 503]);
    // oxlint-disable-next-line no-await-in-loop -- one part at a time
    assert.equal(await send(sent), 200);
    assert.deepEqual(objects.get(key), bytes);
  }
  assert.equal(objects.size, 3);
  const after = await same(digest);
  assert.deepEqual(after.said, { same: true });
  const odd = await same("abc");
  assert.equal(odd.status, 404);
});
