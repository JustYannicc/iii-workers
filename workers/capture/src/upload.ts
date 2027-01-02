import { constants } from "node:buffer";
import type { IncomingMessage } from "node:http";

import { Effect } from "effect";

import { CaptureError } from "./contracts.ts";
import { accept, storageFailure } from "./handlers.ts";
import { readWhole, WHOLE } from "./parts.ts";
import { spool } from "./spool.ts";
import { checkRecordingRoom } from "./store.ts";
import { maxAudio, validItem } from "./validation.ts";

const refusal = (reason: "invalid" | "too_large") =>
  new CaptureError({ reason });

export const declared = (req: IncomingMessage, limit: number) => {
  const length = Number(req.headers["content-length"]);
  if (!Number.isSafeInteger(length) || length <= 0) {
    return Effect.fail(refusal("invalid"));
  }
  return length > limit
    ? Effect.fail(refusal("too_large"))
    : Effect.succeed(length);
};

export const body = (req: IncomingMessage, length: number) =>
  Effect.tryPromise({
    try: async () => {
      // Content-Length is a declaration, not authorization to reserve that much memory.
      const chunks: Buffer[] = [];
      let offset = 0;
      for await (const chunk of req) {
        if (!Buffer.isBuffer(chunk) || offset + chunk.length > length) {
          throw refusal("invalid");
        }
        chunks.push(chunk);
        offset += chunk.length;
      }
      if (!req.complete || offset !== length) {
        throw refusal("invalid");
      }
      return Buffer.concat(chunks, length);
    },
    catch: (error) =>
      error instanceof CaptureError ? error : refusal("invalid"),
  });

const metadata = (bytes: Buffer) =>
  Effect.try({
    try: () => {
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      );
      if (!validItem(value)) {
        throw refusal("invalid");
      }
      return value;
    },
    catch: () => refusal("invalid"),
  });

export const upload = (req: IncomingMessage, id: string) =>
  Effect.gen(function* uploadOriginal() {
    const type = req.headers["content-type"]
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    const header = req.headers["x-flint-item"];
    if (type === WHOLE && header === undefined) {
      const total = yield* declared(req, constants.MAX_STRING_LENGTH);
      const whole = yield* readWhole(req, id, total, metadata).pipe(
        Effect.catchTag("StoreError", (error) =>
          Effect.fail(storageFailure(error))
        )
      );
      return yield* accept(whole.item, whole.recording, whole.pictures);
    }
    if (type === "application/json" && header === undefined) {
      const item = yield* metadata(
        yield* body(req, yield* declared(req, constants.MAX_STRING_LENGTH))
      );
      if (item.id !== id || item.audio !== "") {
        return yield* refusal("invalid");
      }
      return yield* accept(item);
    }
    if (type !== "audio/wav" || header === undefined || Array.isArray(header)) {
      return yield* refusal("invalid");
    }
    const decoded = Buffer.from(header, "base64");
    if (decoded.length > 32_768 || decoded.toString("base64") !== header) {
      return yield* refusal("invalid");
    }
    const item = yield* metadata(decoded);
    if (item.id !== id || item.audio !== "wav") {
      return yield* refusal("invalid");
    }
    const length = yield* declared(req, maxAudio);
    yield* checkRecordingRoom(
      id,
      length +
        Buffer.byteLength(item.text) +
        Buffer.byteLength(item.quote ?? "")
    ).pipe(Effect.mapError(storageFailure));
    return yield* accept(item, yield* spool(req, length));
  }).pipe(Effect.scoped);
