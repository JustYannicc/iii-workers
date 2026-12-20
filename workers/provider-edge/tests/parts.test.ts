import assert from "node:assert/strict";

import { test } from "vitest";

import { assembleOpus } from "../src/audio/assemble.ts";
import { mp3Duration } from "../src/audio/mp3.ts";
import { packetSamples } from "../src/audio/ogg.ts";
import { readWebmOpus } from "../src/audio/webm.ts";
import {
  boundariesOf,
  unwrapped,
  longVoiceName,
  rateOf,
  turnsOf,
} from "../src/edge/protocol.ts";
import { secMsGec } from "../src/edge/token.ts";
import { alignWords } from "../src/words.ts";
import { mp3Frames, webmOpus } from "./fake-edge.ts";

test("the token matches what edge-tts 7.4.2 computes for the same moments", () => {
  // From edge_tts.drm.generate_sec_ms_gec_v2(t), edge-tts 7.4.2.
  assert.equal(
    secMsGec(0),
    "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6"
  );
  assert.equal(
    secMsGec(1_700_000_000),
    "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2"
  );
  assert.equal(
    secMsGec(1_766_000_000.5),
    "1440210458CDAC90-E43109B802C1057B5276E6A8F6B216100B036D9DC967AD3953FBC37922E7A32E"
  );
  assert.equal(
    secMsGec(1_800_000_123),
    "99E54519B490BE5C-E162DB0977FBDCB9B86DD8148BF1BCDC3C0303176CE39852A42B415935C20654"
  );
  // The same five-minute window gives the same token.
  assert.equal(secMsGec(1_800_000_001), secMsGec(1_800_000_123));
});

test("voices go in SSML by Edge's long name; speed as a signed percentage", () => {
  assert.equal(
    longVoiceName("en-US-AndrewNeural"),
    "Microsoft Server Speech Text to Speech Voice (en-US, AndrewNeural)"
  );
  assert.equal(
    longVoiceName("zh-CN-liaoning-XiaobeiNeural"),
    "Microsoft Server Speech Text to Speech Voice (zh-CN-liaoning, XiaobeiNeural)"
  );
  assert.equal(rateOf(1), "+0%");
  assert.equal(rateOf(1.5), "+50%");
  assert.equal(rateOf(0.5), "-50%");
});

test("text is escaped, cleaned of control characters and cut at whitespace into turns", () => {
  assert.deepEqual(turnsOf("a & b <c>\u000Bd"), ["a &amp; b &lt;c&gt; d"]);
  assert.deepEqual(turnsOf("one two three", 8), ["one two", "three"]);
  // A word longer than a turn is cut between characters, never inside an entity.
  assert.deepEqual(turnsOf("aaaa&b", 6), ["aaaa", "&amp;b"]);
  assert.deepEqual(turnsOf(" \u0001 "), []);
  for (const turn of turnsOf("ü ".repeat(3000))) {
    assert.ok(Buffer.byteLength(turn) <= 4096);
  }
});

test("word boundaries are read from audio.metadata in seconds, unescaped", () => {
  const body = JSON.stringify({
    Metadata: [
      {
        Data: {
          Duration: 3_250_000,
          Offset: 1_000_000,
          text: { Text: "It&apos;s" },
        },
        Type: "WordBoundary",
      },
      { Data: {}, Type: "SessionEnd" },
    ],
  });
  assert.deepEqual(boundariesOf(body), [
    { end: 0.425, start: 0.1, text: "It's" },
  ]);
});

test("Edge's words land on the input's words by their letters, one timing per word, in order", () => {
  const input = "Dr. Smith paid $3.50 — for e-mail, ok?";
  const timings = alignWords(input, [
    { end: 0.4, start: 0.1, text: "Dr." },
    { end: 0.7, start: 0.4, text: "Smith" },
    { end: 0.9, start: 0.7, text: "paid" },
    { end: 1.5, start: 0.9, text: "$3.50" },
    { end: 1.7, start: 1.6, text: "for" },
    { end: 1.9, start: 1.7, text: "e" },
    { end: 2.1, start: 1.9, text: "mail" },
    { end: 2.4, start: 2.2, text: "ok" },
  ]);
  assert.deepEqual(
    timings.map(({ text }) => text),
    ["Dr.", "Smith", "paid", "$3.50", "—", "for", "e-mail,", "ok?"]
  );
  // A word Edge did not speak fills the gap; one spoken in two parts spans both.
  assert.deepEqual(timings[4], { end: 1.6, start: 1.5, text: "—" });
  assert.deepEqual(timings[6], { end: 2.1, start: 1.7, text: "e-mail," });
});

test("a boundary that matches no word is passed over, and the count still holds", () => {
  const timings = alignWords("hello world", [
    { end: 0.5, start: 0.1, text: "hello" },
    { end: 0.7, start: 0.6, text: "zzz" },
    { end: 1, start: 0.7, text: "world" },
  ]);
  assert.deepEqual(timings, [
    { end: 0.5, start: 0.1, text: "hello" },
    { end: 1, start: 0.7, text: "world" },
  ]);
  assert.deepEqual(alignWords("only", []), [
    { end: 0, start: 0, text: "only" },
  ]);
});

test("an MP3's duration is its frames counted, skipping a leading Info frame and a short last one", () => {
  assert.equal(mp3Duration(mp3Frames(10)), 0.24);
  const info = mp3Frames(3);
  info.set(Buffer.from("Info"), 13);
  assert.equal(mp3Duration(info), 0.048);
  assert.equal(mp3Duration(mp3Frames(4).subarray(0, 500)), 0.072);
  assert.equal(mp3Duration(new Uint8Array(100)), undefined);
});

test("an Opus packet's samples are read from its first byte", () => {
  assert.equal(packetSamples(new Uint8Array([0xf8])), 960);
  assert.equal(packetSamples(new Uint8Array([0xf9])), 1920);
  assert.equal(packetSamples(new Uint8Array([0xfb, 0x03])), 2880);
  assert.equal(packetSamples(new Uint8Array([0x08])), 960);
});

test("WebM with unknown sizes gives its OpusHead and every packet; turns become one Ogg stream", () => {
  const stream = readWebmOpus(webmOpus(5));
  assert.equal(stream.packets.length, 5);
  assert.equal(
    Buffer.from(stream.head.subarray(0, 8)).toString("latin1"),
    "OpusHead"
  );
  const whole = assembleOpus([webmOpus(50), webmOpus(25)]);
  // The second turn starts where the first's 50 packets end, less the first pre-skip, plus its own.
  assert.deepEqual(whole.starts, [0, 1]);
  assert.equal(whole.durationSecs, (75 * 960 - 312) / 48_000);
  const pages =
    Buffer.from(whole.audio).toString("latin1").split("OggS").length - 1;
  assert.ok(pages >= 3);
  assert.throws(() => readWebmOpus(new Uint8Array([1, 2, 3])), {
    name: "NotWebmOpusError",
  });
});

test("an offset that wrapped at 2^32 ticks is moved on, so a long turn's times keep growing", () => {
  const wrap = 2 ** 32 / 10_000_000;
  const times = unwrapped([
    { end: 429, start: 428.5, text: "late" },
    { end: 1, start: 0.6, text: "wrapped" },
    { end: 1.4, start: 1.1, text: "after" },
  ]);
  assert.deepEqual(
    times.map(({ start }) => Math.round(start * 1000) / 1000),
    [
      428.5,
      Math.round((0.6 + wrap) * 1000) / 1000,
      Math.round((1.1 + wrap) * 1000) / 1000,
    ]
  );
  // A small step back is Edge's own, not a wrap.
  assert.equal(
    unwrapped([
      { end: 2, start: 1.5, text: "a" },
      { end: 1.6, start: 1.2, text: "b" },
    ])[1]?.start,
    1.2
  );
});

test("a word too long for one turn is cut between whole characters, an emoji of several code points kept whole", () => {
  const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
  // 18 bytes each: by code point a limit of 25 would cut the second one in the middle.
  const turns = turnsOf(family.repeat(3), 25);
  assert.deepEqual(turns, [family, family, family]);
});

test("a grapheme longer than a turn by itself is cut by code point, so no turn passes the limit", () => {
  const turns = turnsOf(`Z${"\u0301".repeat(5000)}`);
  assert.ok(turns.length > 1);
  for (const turn of turns) {
    assert.ok(Buffer.byteLength(turn) <= 4096);
  }
});
