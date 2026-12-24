// The samples inside a kept recording, and a plain WAV around a stretch of them. Every recording
// was checked by validAudio before it was kept.

export interface Pcm {
  /** Bytes of one sample of every channel. */
  readonly frame: number;
  readonly rate: number;
  readonly samples: Buffer;
}

/** The 16-bit samples of a WAV; undefined when it has none. */
export const pcmOf = (bytes: Uint8Array): Pcm | undefined => {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let frame = 0;
  let rate = 0;
  let at = 12;
  while (at + 8 <= file.length) {
    const name = file.toString("latin1", at, at + 4);
    const size = file.readUInt32LE(at + 4);
    const start = at + 8;
    if (name === "fmt " && start + 16 <= file.length) {
      rate = file.readUInt32LE(start + 4);
      frame = file.readUInt16LE(start + 12);
    }
    if (name === "data") {
      return frame > 0 && rate > 0
        ? { frame, rate, samples: file.subarray(start, start + size) }
        : undefined;
    }
    at = start + size + (size % 2);
  }
  return undefined;
};

/** The samples from `start` to `end`, in bytes, as a file. */
export const wav = (pcm: Pcm, start: number, end: number): Buffer => {
  const samples = pcm.samples.subarray(start, end);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(pcm.frame / 2, 22);
  header.writeUInt32LE(pcm.rate, 24);
  header.writeUInt32LE(pcm.rate * pcm.frame, 28);
  header.writeUInt16LE(pcm.frame, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
};
