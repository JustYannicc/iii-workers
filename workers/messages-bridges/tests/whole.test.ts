// A message is sent as it was approved, or not at all: the bridge would cut a long text, leave out a
// caption or drop a file, and the homeserver says all the same that it was sent.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { ROOM } from "./homeserver.ts";
import { world } from "./world.ts";

/** What a bridge writes, as the ones in use do, with small limits. */
const FEATURES = {
  file: {
    "m.audio": { caption: -1, mime_types: { "audio/ogg": 2 } },
    "m.file": {
      caption: 2,
      max_caption_length: 10,
      max_size: 1_500_000,
      mime_types: { "*/*": 2 },
    },
    "m.image": {
      caption: 2,
      max_size: 4,
      mime_types: { "image/*": 1, "image/heic": -2 },
    },
    "m.video": { caption: 2, mime_types: null },
  },
  max_text_length: 10,
};

const chat = async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await w.keep("personal");
  /** How a message ends: sent, or why not, and then that nothing reached the homeserver. */
  const sending = async (
    sent: Pick<typeof c.send.input.Type, "attachment" | "text">
  ) => {
    const before = w.hs.recorded.length;
    const result = await w.run(
      call(c.send, { account: `whatsapp:${LOGIN}`, chat: ROOM, ...sent })
    );
    const wrote = w.hs.recorded
      .slice(before)
      .filter(({ method }) => method !== "GET").length;
    if (result._tag === "Success") {
      assert.equal(wrote, sent.attachment === undefined ? 1 : 2);
      return "sent";
    }
    assert.equal(wrote, 0);
    return JSON.stringify(result.failure);
  };
  return { sending, w };
};

const file = (mime_type: string, bytes = 3) => ({
  base64: Buffer.alloc(bytes).toString("base64"),
  file_name: "a.bin",
  mime_type,
});

test("a text goes up to the length the network takes, and not beyond", async () => {
  const { sending, w } = await chat();
  w.hs.features(ROOM, FEATURES);
  assert.equal(await sending({ text: "1234567890" }), "sent");
  assert.match(
    await sending({ text: "12345678901" }),
    /"NotSupported".*10 characters at most in one message/u
  );
});

for (const [what, sent, why] of [
  ["a file", { attachment: file("application/pdf") }, undefined],
  [
    "a file with a caption",
    { attachment: file("application/pdf"), text: "1234567890" },
    undefined,
  ],
  [
    "a file with an empty caption",
    { attachment: file("audio/ogg"), text: "" },
    undefined,
  ],
  [
    "a voice note, whatever follows its type",
    { attachment: file("audio/ogg; codecs=opus") },
    undefined,
  ],
  ["a picture by its kind", { attachment: file("image/png") }, undefined],
  [
    "a file with a caption that is too long",
    { attachment: file("application/pdf"), text: "12345678901" },
    /10 characters at most beside a file/u,
  ],
  [
    "a caption the network leaves out",
    { attachment: file("audio/ogg"), text: "listen" },
    /takes no caption with a file of this type/u,
  ],
  [
    "a type it refuses among a kind it takes",
    { attachment: file("image/heic") },
    /takes no file of this type/u,
  ],
  [
    "a type it does not name",
    { attachment: file("audio/flac") },
    /takes no file of this type/u,
  ],
  [
    "a kind without types",
    { attachment: file("video/mp4") },
    /takes no file of this type/u,
  ],
  [
    "a file that is too large",
    { attachment: file("image/png", 5) },
    /up to 0 MB in this chat, and this one is larger/u,
  ],
] as const) {
  test(`${what} ${why === undefined ? "is sent" : "is refused, and nothing is uploaded"}`, async () => {
    const { sending, w } = await chat();
    w.hs.features(ROOM, FEATURES);
    const end = await sending(sent);
    if (why === undefined) {
      assert.equal(end, "sent");
    } else {
      assert.match(end, /"_tag":"NotSupported"/u);
      assert.match(end, why);
    }
  });
}

test("a room whose bridge says nothing of it is not held to it", async () => {
  const { sending, w } = await chat();
  const long = "x".repeat(5000);
  assert.equal(await sending({ text: long }), "sent");
  assert.equal(
    await sending({ attachment: file("audio/ogg"), text: long }),
    "sent"
  );
  w.hs.features(ROOM, { delete: 2 });
  assert.equal(await sending({ text: long }), "sent");
  assert.equal(await sending({ attachment: file("audio/flac") }), "sent");
});

test("what it says of files that cannot be read holds a file back, and no text", async () => {
  const { sending, w } = await chat();
  w.hs.features(ROOM, { file: { "m.file": "all" } });
  assert.match(
    await sending({ attachment: file("application/pdf") }),
    /"Refused".*in a shape this version does not know/u
  );
  assert.equal(await sending({ text: "hello" }), "sent");
});
