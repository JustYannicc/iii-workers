// A capture sent whole in one request: its item as JSON, then its pictures, then its recording,
// directly after each other. All of it is here before any of it is kept, so a capture never exists
// without its picture, and one that was thrown away on the device leaves nothing behind.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { Effect } from "effect";

import { CaptureError } from "./contracts.ts";
import type { Item, Picture } from "./contracts.ts";
import { spool } from "./spool.ts";
import { checkRecordingRoom } from "./store.ts";
import { maxAudio, maxPicture } from "./validation.ts";

/** The media type of such a request. */
export const WHOLE = "application/vnd.iii.capture";
const ITEM_BYTES = "x-capture-item-bytes";
const MAX_ITEM_BYTES = 4 * 1024 * 1024;

const invalid = () => new CaptureError({ reason: "invalid" });
const tooLarge = () => new CaptureError({ reason: "too_large" });

const STARTS = {
  "image/jpeg": Buffer.from("ffd8ff", "hex"),
  "image/png": Buffer.from("89504e470d0a1a0a", "hex"),
} satisfies Record<Picture["type"], Buffer>;

/** Whether `bytes` are the picture that `said` describes: its length, its digest and its kind. */
export const isPicture = (said: Picture, bytes: Buffer) => {
  const start = STARTS[said.type];
  return (
    bytes.length === said.bytes &&
    bytes.subarray(0, start.length).equals(start) &&
    createHash("sha256").update(bytes).digest("hex") === said.sha256
  );
};

/** Reads a request in pieces of known length, and the rest as it comes. */
const pieces = (req: IncomingMessage) => {
  // A refusal half way must leave the socket open long enough to be answered.
  const chunks: AsyncIterator<unknown, undefined> = req.iterator({
    destroyOnReturn: false,
  });
  let held: Buffer = Buffer.alloc(0);
  const more = async () => {
    const { done, value } = await chunks.next();
    if (done === true) {
      return false;
    }
    if (!Buffer.isBuffer(value)) {
      throw invalid();
    }
    held = value;
    return true;
  };
  return {
    async *rest() {
      if (held.length > 0) {
        yield held;
      }
      // oxlint-disable-next-line no-await-in-loop -- a stream is read in its order
      while (await more()) {
        yield held;
      }
    },
    async take(length: number) {
      const parts: Buffer[] = [];
      let missing = length;
      while (missing > 0) {
        // oxlint-disable-next-line no-await-in-loop -- a stream is read in its order
        if (held.length === 0 && !(await more())) {
          throw invalid();
        }
        const part = held.subarray(0, missing);
        held = held.subarray(part.length);
        parts.push(part);
        missing -= part.length;
      }
      return Buffer.concat(parts, length);
    },
  };
};

const take = (from: ReturnType<typeof pieces>, length: number) =>
  Effect.tryPromise({
    catch: invalid,
    try: async () => await from.take(length),
  });

const itemLength = (req: IncomingMessage) => {
  const said = req.headersDistinct[ITEM_BYTES] ?? [];
  const length = Number(said[0]);
  if (said.length !== 1 || !/^[1-9]\d{0,9}$/u.test(said[0] ?? "")) {
    return Effect.fail(invalid());
  }
  return length > MAX_ITEM_BYTES
    ? Effect.fail(tooLarge())
    : Effect.succeed(length);
};

/** The item, its pictures and its recording from one request of `total` bytes. */
export const readWhole = (
  req: IncomingMessage,
  id: string,
  total: number,
  decode: (bytes: Buffer) => Effect.Effect<Item, CaptureError>
) =>
  Effect.gen(function* readCapture() {
    const length = yield* itemLength(req);
    if (length > total) {
      return yield* invalid();
    }
    const from = pieces(req);
    const item = yield* decode(yield* take(from, length));
    if (item.id !== id) {
      return yield* invalid();
    }
    const described = item.pictures ?? [];
    if (described.some(({ bytes }) => bytes > maxPicture)) {
      return yield* tooLarge();
    }
    const left = described.reduce(
      (sum, { bytes }) => sum - bytes,
      total - length
    );
    // What is left is the recording. Without one nothing may be.
    if (item.audio === "wav" ? left <= 0 : left !== 0) {
      return yield* invalid();
    }
    if (left > maxAudio) {
      return yield* tooLarge();
    }
    yield* checkRecordingRoom(id, total);
    const pictures: Buffer[] = [];
    for (const said of described) {
      const bytes = yield* take(from, said.bytes);
      if (!isPicture(said, bytes)) {
        return yield* invalid();
      }
      pictures.push(bytes);
    }
    const recording =
      item.audio === "wav" ? yield* spool(req, left, from.rest()) : undefined;
    return { item, pictures, recording };
  });
