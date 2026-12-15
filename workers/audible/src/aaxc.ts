/* oxlint-disable no-await-in-loop -- an MP4 is walked box by box: where the next box starts is in the one just read, so the reads cannot run side by side. */
// Audible's AAXC files are MP4 audio whose samples are encrypted: each audio sample's whole
// 16-byte blocks with AES-128-CBC under the book's key, the IV starting again at every sample,
// and the bytes after the last whole block left as they are. The sample entry is called `aavd`
// instead of `mp4a`. Undoing both gives the same AAC audio in an ordinary M4B, chapters and tags
// included, without encoding anything again: what ffmpeg does with `-audible_key`/`-audible_iv`
// (libavformat/mov.c, `aax_filter`), done here in place on a file so a book never has to fit in
// memory. Only the track whose entry is `aavd` is touched; the chapter text track is plain. The
// file's major brand is `aaxc`, which is also what tells ffmpeg to decrypt; a decrypted book says
// `M4B `.
import { createCipheriv, createDecipheriv } from "node:crypto";
import { open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";

/** Where reading a file as AAXC stopped: a code that holds nothing of the file's own bytes. */
export type NotAaxcCode =
  | "short_read"
  | "box_overflow"
  | "entries_overflow"
  | "samples_overflow"
  | "samples_mismatch"
  | "bad_key"
  | "no_audio"
  | "chunk_overflow";

/** Why a file could not be read as AAXC. */
export class NotAaxcError extends Error {
  override readonly name = "NotAaxcError";
  readonly code: NotAaxcCode;
  constructor(code: NotAaxcCode, message: string) {
    super(message);
    this.code = code;
  }
}

interface Box {
  readonly type: string;
  /** Where the box starts in the file. */
  readonly start: number;
  /** Where its payload starts, after the header. */
  readonly body: number;
  readonly end: number;
}

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

const readAt = async (file: FileHandle, position: number, length: number) => {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  if (bytesRead !== length) {
    throw new NotAaxcError(
      "short_read",
      `the file ends inside a box at byte ${position}`
    );
  }
  return buffer;
};

/** The boxes directly inside [from, to). */
const boxes = async (file: FileHandle, from: number, to: number) => {
  const found: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    const head = await readAt(file, at, 8);
    let size = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    let body = at + 8;
    if (size === 1) {
      const large = await readAt(file, at + 8, 8);
      size = Number(large.readBigUInt64BE(0));
      body = at + 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < body - at || at + size > to) {
      throw new NotAaxcError(
        "box_overflow",
        `a box at byte ${at} does not fit`
      );
    }
    found.push({ body, end: at + size, start: at, type });
    at += size;
  }
  return found;
};

/** One track's sample table: where each sample is, and where its entry's type is written. */
interface Track {
  readonly entryTypeAt: number;
  readonly entryType: string;
  readonly sizes: readonly number[];
  readonly chunkOffsets: readonly number[];
  /** [first chunk (1-based), samples per chunk], as stsc lists them. */
  readonly runs: readonly (readonly [number, number])[];
}

const child = (list: readonly Box[], type: string) =>
  list.find((box) => box.type === type);

/**
 * A table of `count` entries of `width` bytes at `from`, refused when it does not fit inside its
 * box: a count from a damaged or hostile file never decides how much is allocated.
 */
const readTable = async (
  file: FileHandle,
  box: Box,
  from: number,
  count: number,
  width: number
) => {
  if (from + count * width > box.end) {
    throw new NotAaxcError(
      "entries_overflow",
      `a box at byte ${box.start} lists ${count} entries and has room for fewer`
    );
  }
  return await readAt(file, from, count * width);
};

const readTrack = async (
  file: FileHandle,
  stbl: Box
): Promise<Track | null> => {
  const inside = await boxes(file, stbl.body, stbl.end);
  const stsd = child(inside, "stsd");
  const stsz = child(inside, "stsz");
  const stsc = child(inside, "stsc");
  const stco = child(inside, "stco") ?? child(inside, "co64");
  if (!stsd || !stsz || !stsc || !stco) {
    return null;
  }
  // stsd: version and flags, entry count, then the entries; the first is the one in use.
  const entryTypeAt = stsd.body + 8 + 4;
  const entryTypeBytes = await readAt(file, entryTypeAt, 4);
  const entryType = entryTypeBytes.toString("latin1");

  const sizeHead = await readAt(file, stsz.body, 12);
  const fixed = sizeHead.readUInt32BE(4);
  const count = sizeHead.readUInt32BE(8);
  const sizes: number[] = [];
  if (fixed === 0) {
    const table = await readTable(file, stsz, stsz.body + 12, count, 4);
    for (let index = 0; index < count; index += 1) {
      sizes.push(table.readUInt32BE(index * 4));
    }
  } else {
    // Every sample the same size. Their total cannot be more than the file, so a count that says
    // otherwise is refused before anything is built from it.
    const { size } = await file.stat();
    if (count * fixed > size) {
      throw new NotAaxcError(
        "samples_overflow",
        `the sample table lists ${count} samples of ${fixed} bytes, more than the file holds`
      );
    }
    // Pushed one by one: a spread of a long book's samples would not fit on the stack.
    for (let index = 0; index < count; index += 1) {
      sizes.push(fixed);
    }
  }

  const runHead = await readAt(file, stsc.body + 4, 4);
  const runCount = runHead.readUInt32BE(0);
  const runTable = await readTable(file, stsc, stsc.body + 8, runCount, 12);
  const runs: [number, number][] = [];
  for (let index = 0; index < runCount; index += 1) {
    runs.push([
      runTable.readUInt32BE(index * 12),
      runTable.readUInt32BE(index * 12 + 4),
    ]);
  }

  const wide = stco.type === "co64";
  const chunkHead = await readAt(file, stco.body + 4, 4);
  const chunkCount = chunkHead.readUInt32BE(0);
  const offsetTable = await readTable(
    file,
    stco,
    stco.body + 8,
    chunkCount,
    wide ? 8 : 4
  );
  const chunkOffsets: number[] = [];
  for (let index = 0; index < chunkCount; index += 1) {
    chunkOffsets.push(
      wide
        ? Number(offsetTable.readBigUInt64BE(index * 8))
        : offsetTable.readUInt32BE(index * 4)
    );
  }
  return { chunkOffsets, entryType, entryTypeAt, runs, sizes };
};

/** Every track's sample table in the file. */
const tracks = async (file: FileHandle) => {
  const { size } = await file.stat();
  const found: Track[] = [];
  const walk = async (from: number, to: number): Promise<void> => {
    for (const box of await boxes(file, from, to)) {
      if (box.type === "stbl") {
        const track = await readTrack(file, box);
        if (track) {
          found.push(track);
        }
      } else if (CONTAINERS.has(box.type)) {
        await walk(box.body, box.end);
      }
    }
  };
  await walk(0, size);
  return found;
};

/** Each chunk's offset and the sizes of its samples, in file order. */
const chunks = (track: Track) => {
  const out: { offset: number; sizes: number[] }[] = [];
  let sample = 0;
  for (let chunk = 1; chunk <= track.chunkOffsets.length; chunk += 1) {
    const run = track.runs.findLast(([first]) => first <= chunk);
    const perChunk = run ? run[1] : 0;
    const sizes = track.sizes.slice(sample, sample + perChunk);
    sample += perChunk;
    out.push({ offset: track.chunkOffsets[chunk - 1] ?? 0, sizes });
  }
  if (sample !== track.sizes.length) {
    throw new NotAaxcError(
      "samples_mismatch",
      `the sample table places ${sample} samples but lists ${track.sizes.length}`
    );
  }
  return out;
};

type Direction = "decrypt" | "encrypt";

const transform = (
  direction: Direction,
  key: Buffer,
  iv: Buffer,
  data: Buffer
) => {
  const cipher =
    direction === "decrypt"
      ? createDecipheriv("aes-128-cbc", key, iv)
      : createCipheriv("aes-128-cbc", key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
};

const rewrite = async (
  path: string,
  direction: Direction,
  [from, to]: readonly [string, string],
  brand: string,
  key: Buffer,
  iv: Buffer
) => {
  if (key.length !== 16 || iv.length !== 16) {
    throw new NotAaxcError("bad_key", "a book's key and IV are 16 bytes each");
  }
  const file = await open(path, "r+");
  try {
    const all = await tracks(file);
    const audio = all.filter((track) => track.entryType === from);
    if (audio.length === 0) {
      throw new NotAaxcError(
        "no_audio",
        `no track has a sample entry of type ${from}`
      );
    }
    const stats = await file.stat();
    let samples = 0;
    for (const track of audio) {
      for (const { offset, sizes } of chunks(track)) {
        const length = sizes.reduce((sum, size) => sum + size, 0);
        if (length === 0) {
          continue;
        }
        // Checked before anything is allocated for it.
        if (offset + length > stats.size) {
          throw new NotAaxcError(
            "chunk_overflow",
            `a chunk at byte ${offset} runs past the end of the file`
          );
        }
        const chunk = await readAt(file, offset, length);
        let at = 0;
        for (const size of sizes) {
          const whole = size - (size % 16);
          if (whole > 0) {
            transform(direction, key, iv, chunk.subarray(at, at + whole)).copy(
              chunk,
              at
            );
          }
          at += size;
          samples += 1;
        }
        await file.write(chunk, 0, length, offset);
      }
      await file.write(Buffer.from(to, "latin1"), 0, 4, track.entryTypeAt);
    }
    const { size } = await file.stat();
    const ftyp = child(await boxes(file, 0, size), "ftyp");
    if (ftyp) {
      await file.write(Buffer.from(brand, "latin1"), 0, 4, ftyp.body);
    }
    return { samples };
  } finally {
    await file.close();
  }
};

/** Turn an AAXC file into a playable M4B in place, with the book's key and IV. */
export const decryptInPlace = async (path: string, key: Buffer, iv: Buffer) =>
  await rewrite(path, "decrypt", ["aavd", "mp4a"], "M4B ", key, iv);

/** The reverse, for making test files: an M4A becomes what Audible would serve. */
export const encryptInPlace = async (path: string, key: Buffer, iv: Buffer) =>
  await rewrite(path, "encrypt", ["mp4a", "aavd"], "aaxc", key, iv);
