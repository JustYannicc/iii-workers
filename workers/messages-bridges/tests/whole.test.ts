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
      mime_types: {
        "*/*": 2,
        "application/x-lost": -1,
        "application/x-never": -2,
      },
    },
    "m.image": {
      caption: 2,
      max_size: 4,
      mime_types: { "image/gif": -2, "image/png": 1, "image/tiff": -1 },
    },
    "m.video": { mime_types: { "video/*": 1 } },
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
      return `sent as ${JSON.stringify(w.hs.all().at(-1)?.content.msgtype).slice(1, -1)}`;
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
  assert.equal(await sending({ text: "1234567890" }), "sent as m.text");
  assert.match(
    await sending({ text: "12345678901" }),
    /"NotSupported".*10 characters at most in one message/u
  );
});

for (const [what, sent, end] of [
  ["a file", { attachment: file("application/pdf") }, "sent as m.file"],
  [
    "a file with a caption",
    { attachment: file("application/pdf"), text: "1234567890" },
    "sent as m.file",
  ],
  [
    "a file with an empty caption",
    { attachment: file("audio/ogg"), text: "" },
    "sent as m.audio",
  ],
  [
    "a voice note, whatever follows its type",
    { attachment: file("audio/ogg;codecs=opus") },
    "sent as m.audio",
  ],
  ["a picture", { attachment: file("image/png") }, "sent as m.image"],
  [
    "a caption of which nothing is said",
    { attachment: file("video/mp4"), text: "look" },
    "sent as m.video",
  ],
  [
    "a picture of a type the network does not know as one",
    { attachment: file("image/heic", 5), text: "look" },
    "sent as m.file",
  ],
  [
    "sound of a type it does not name",
    { attachment: file("audio/flac") },
    "sent as m.file",
  ],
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
    "a type it does not take at all",
    { attachment: file("application/x-never") },
    /takes no file of this type/u,
  ],
  [
    "a picture that is too large as one",
    { attachment: file("image/png", 5) },
    "sent as m.file",
  ],
  [
    "a picture of a type that is lost as one",
    { attachment: file("image/tiff") },
    "sent as m.file",
  ],
  [
    "a type that is lost in any form",
    { attachment: file("application/x-lost") },
    /takes no file of this type/u,
  ],
  [
    "a type refused by name, which the bridge treats the same as a plain file",
    { attachment: file("image/gif") },
    /takes no file of this type/u,
  ],
  [
    "a file that is too large in any form",
    { attachment: file("image/png", 1_500_001) },
    /up to 1\.5 MB \(1,500,000 bytes\) in this chat, and this one has 1,500,001/u,
  ],
] as const) {
  test(`${what} ${end instanceof RegExp ? "is refused, and nothing is uploaded" : "is sent"}`, async () => {
    const { sending, w } = await chat();
    w.hs.features(ROOM, FEATURES);
    const ended = await sending(sent);
    if (end instanceof RegExp) {
      assert.match(ended, /"_tag":"NotSupported"/u);
      assert.match(ended, end);
    } else {
      assert.equal(ended, end);
    }
  });
}

test("a kind of which the bridge names no types is not taken", async () => {
  const { sending, w } = await chat();
  w.hs.features(ROOM, { file: { "m.file": { mime_types: null } } });
  assert.match(
    await sending({ attachment: file("application/pdf") }),
    /takes no file of this type/u
  );
});

test("a voice note's type is written as the bridge knows it", async () => {
  const { sending, w } = await chat();
  await sending({ attachment: file("audio/ogg;codecs=opus") });
  assert.deepEqual(w.hs.all().at(-1)?.content.info, {
    mimetype: "audio/ogg; codecs=opus",
    size: 3,
  });
});

test("a room whose bridge says nothing of it is not held to it", async () => {
  const { sending, w } = await chat();
  const long = "x".repeat(5000);
  assert.equal(await sending({ text: long }), "sent as m.text");
  assert.equal(
    await sending({ attachment: file("audio/ogg"), text: long }),
    "sent as m.audio"
  );
  // One that writes, but nothing of files, takes none (mautrix-go v0.34.0 bridgev2/portal.go L1240).
  w.hs.features(ROOM, { delete: 2 });
  assert.equal(await sending({ text: long }), "sent as m.text");
  assert.match(
    await sending({ attachment: file("application/pdf") }),
    /takes no file of this type/u
  );
});

test("what it says of a file that cannot be read holds that kind back, and nothing else", async () => {
  const { sending, w } = await chat();
  w.hs.features(ROOM, { file: { ...FEATURES.file, "m.file": "all" } });
  assert.match(
    await sending({ attachment: file("application/pdf") }),
    /"Refused".*in a shape this version does not know/u
  );
  assert.equal(
    await sending({ attachment: file("image/png") }),
    "sent as m.image"
  );
  assert.equal(await sending({ text: "hello" }), "sent as m.text");
});
