import { Buffer } from "node:buffer";

import { event } from "./wyoming-wire.ts";

// The same canonical mono PCM16LE layout in both directions. Comparing the
// entire header also checks the file size, encoding, alignment and byte rate.
const header = (rate: number, length: number) => {
  const bytes = Buffer.alloc(44);
  bytes.write("RIFF");
  bytes.writeUInt32LE(length + 36, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(length, 40);
  return bytes;
};

export const recording = (pcm: Buffer) =>
  Buffer.concat([header(16_000, pcm.length), pcm]).toString("base64");

export const audioEvents = (encoded: string) => {
  if (encoded.length > 16 * 1024 * 1024) {
    return;
  }
  const wav = Buffer.from(encoded, "base64");
  if (
    wav.length < 46 ||
    wav.length % 2 !== 0 ||
    wav.toString("base64") !== encoded
  ) {
    return;
  }
  const rate = wav.readUInt32LE(24);
  if (
    rate < 8000 ||
    rate > 192_000 ||
    !wav.subarray(0, 44).equals(header(rate, wav.length - 44))
  ) {
    return;
  }
  const format = { channels: 1, rate, width: 2 };
  const events = [event("audio-start", format)];
  const size = 8192;
  for (let offset = 44; offset < wav.length; offset += size) {
    events.push(
      event("audio-chunk", format, wav.subarray(offset, offset + size))
    );
  }
  events.push(event("audio-stop", {}));
  return events;
};
