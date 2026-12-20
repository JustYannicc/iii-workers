// The audio a caller gets: 16-bit mono PCM as sherpa-onnx made it, in a WAV container or raw
// (`audio/pcm;rate=<Hz>`, since the rate is the model's and llm-router passes on only the mime).
// MP3 and Opus need an encoder: the free ones (LAME) are LGPL, which this bundle does not take,
// so those requests are answered as WAV, and `mime` says so, as llm-router's contract allows.

export interface Framed {
  readonly bytes: Buffer;
  readonly mime: string;
}

/** A RIFF/WAVE header around 16-bit little-endian mono PCM. */
export const wav = (pcm: Buffer, sampleRate: number): Buffer => {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
};

/** The audio in the format asked for, or WAV for a format this worker does not make. */
export const frame = (
  pcm: Buffer,
  sampleRate: number,
  format: string | null | undefined
): Framed =>
  format?.trim().toLowerCase() === "pcm16" ||
  format?.trim().toLowerCase() === "pcm"
    ? { bytes: pcm, mime: `audio/pcm;rate=${sampleRate}` }
    : { bytes: wav(pcm, sampleRate), mime: "audio/wav" };
