// One release bundle to disk: resumed from a `.part` file a broken download left, hashed on the
// way, and checked against the catalog's SHA-256 before anything unpacks it.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { rename, rm, stat, truncate } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface Fetched {
  readonly bytes: number;
  readonly sha256: string;
}

/** A running hash of what is on disk already, left open for the rest (piping into it would end it). */
const hashOf = async (file: string) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    // No encoding is set, so the stream reads Buffers.
    if (Buffer.isBuffer(chunk)) {
      hash.update(chunk);
    }
  }
  return hash;
};

/**
 * Download `url` to `into`, through `into.part`, resuming what is there. A whole `into` an
 * earlier install left (its unpacking failed) is hashed and handed back instead. `progress`
 * hears the bytes on disk as they grow. Fails when the server answers neither 200 nor 206.
 */
export const download = async (options: {
  readonly url: string;
  readonly into: string;
  readonly total: number;
  readonly progress: (received: number) => void;
  readonly signal: AbortSignal;
}): Promise<Fetched> => {
  const part = `${options.into}.part`;
  if (existsSync(options.into) && !existsSync(part)) {
    const whole = await stat(options.into);
    options.progress(whole.size);
    const kept = await hashOf(options.into);
    return { bytes: whole.size, sha256: kept.digest("hex") };
  }
  let have = 0;
  if (existsSync(part)) {
    const onDisk = await stat(part);
    have = onDisk.size;
  }
  if (have > options.total) {
    await truncate(part, 0);
    have = 0;
  }
  let hash = have > 0 ? await hashOf(part) : createHash("sha256");
  if (have < options.total) {
    const response = await fetch(options.url, {
      headers: have > 0 ? { range: `bytes=${have}-` } : {},
      redirect: "follow",
      signal: options.signal,
    });
    if (response.status === 200 && have > 0) {
      // The server sent it whole: start over.
      hash = createHash("sha256");
      have = 0;
    } else if (response.status !== 200 && response.status !== 206) {
      throw new Error(`the release answered HTTP ${response.status}`);
    }
    if (response.body === null) {
      throw new Error("the release answered with no body");
    }
    options.progress(have);
    const counted = hash;
    let received = have;
    await pipeline(
      Readable.fromWeb(response.body),
      new Transform({
        transform: (chunk: Buffer, _encoding, done) => {
          counted.update(chunk);
          received += chunk.length;
          options.progress(received);
          done(null, chunk);
        },
      }),
      createWriteStream(part, { flags: have > 0 ? "a" : "w" }),
      { signal: options.signal }
    );
    have = received;
  }
  const sha256 = hash.digest("hex");
  await rename(part, options.into);
  return { bytes: have, sha256 };
};

/** Remove a bundle and its partial download. */
export const discard = async (file: string) => {
  await rm(file, { force: true });
  await rm(`${file}.part`, { force: true });
};
