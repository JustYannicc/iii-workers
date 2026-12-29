// The bucket for outgoing files, in iii's storage worker. Everything this worker writes lies under
// two prefixes with random names, and only such keys are ever deleted, whatever else is in there.
import { randomUUID } from "node:crypto";

import { Clock, Context, Duration, Effect, Semaphore } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { call } from "iii-effect";
import {
  deleteObject,
  headObject,
  listObjects,
  presignUrl,
} from "iii-effect-adapters/storage";
import type { CallFailed } from "iii-effect/contract";

import { NotPut } from "./contracts.ts";
import { NOTE_ENTRY, sha256 } from "./note.ts";
import type { writeNote } from "./note.ts";
import { MB } from "./settings.ts";
import { copyObject } from "./stock.ts";

/** Which bucket, and the turn its writers take, so that two files never pass one limit together. */
export class Bucket extends Context.Service<
  Bucket,
  { readonly name: string; readonly turn: Semaphore.Semaphore }
>()("outgoing/Bucket") {}

export const bucket = (name: string): Bucket["Service"] => ({
  name,
  turn: Semaphore.makeUnsafe(1),
});

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const OURS = new RegExp(`^(?:chats/[0-9a-f]{64}|arriving)/${UUID}$`, "u");

/** The files of one chat lie together, so what they take can be counted. */
const folderOf = (mark: string) => `chats/${mark}/`;

const SIGNED_SECONDS = 300;
const TRANSFER_TIMEOUT = Duration.minutes(2);
const PAGE = 1000;
// Nothing is served as what it claims to be: a signed address to an HTML file must not open a page.
const CONTENT_TYPE = "application/octet-stream";

const away = (explanation: string) =>
  new NotPut({ explanation, reason: "unavailable" });

/** A failed call to storage. Its own words stay out, since they name the key. */
const storageFailed = (failed: CallFailed) => {
  if (failed.code === "function_not_found") {
    return away("iii's storage worker is not running on this engine.");
  }
  if (failed.message.includes("UNKNOWN_BUCKET")) {
    return away("The bucket for outgoing files does not exist in storage.");
  }
  return away("iii's storage worker did not keep the file. Try again later.");
};

const transferFailed = () =>
  away("The file could not be moved into storage. Try again later.");

/** Every object of ours in the bucket. */
const everything = Effect.gen(function* listing() {
  const { name } = yield* Bucket;
  const found: (typeof listObjects.output.Type)["objects"][number][] = [];
  let cursor: string | undefined;
  do {
    const request = { bucket: name, limit: PAGE, prefix: "" };
    const page: typeof listObjects.output.Type = yield* call(
      listObjects,
      cursor === undefined ? request : { ...request, cursor }
    );
    found.push(...page.objects.filter(({ key }) => OURS.test(key)));
    cursor = page.next_cursor ?? undefined;
  } while (cursor !== undefined);
  return found;
});

const taken = (objects: readonly { readonly size: number }[]) =>
  objects.reduce((sum, { size }) => sum + Math.max(size, MB), 0);

/** Refuses a file that would take a chat or the bucket past its limit. */
export const requireRoom = (request: {
  readonly mark: string;
  readonly maxBucketMb: number;
  readonly maxChatMb: number;
  readonly size: number;
}) =>
  Effect.gen(function* room() {
    const objects = yield* everything.pipe(Effect.mapError(storageFailed));
    const needed = Math.max(request.size, MB);
    const own = objects.filter(({ key }) =>
      key.startsWith(folderOf(request.mark))
    );
    if (taken(own) + needed > request.maxChatMb * MB) {
      return yield* new NotPut({
        explanation: `The files this chat handed on would take more than ${request.maxChatMb} MB together. They are deleted by themselves with time.`,
        reason: "chat_full",
      });
    }
    if (taken(objects) + needed > request.maxBucketMb * MB) {
      return yield* new NotPut({
        explanation: `The files of all chats would take more than ${request.maxBucketMb} MB together. They are deleted by themselves with time.`,
        reason: "bucket_full",
      });
    }
  });

const signed = (key: string, method: "GET" | "PUT") =>
  Effect.gen(function* signing() {
    const { name } = yield* Bucket;
    const request = {
      bucket: name,
      expires_in_seconds: SIGNED_SECONDS,
      key,
      method,
    };
    const { url } = yield* call(
      presignUrl,
      method === "PUT" ? { ...request, content_type: CONTENT_TYPE } : request
    ).pipe(Effect.mapError(storageFailed));
    return url;
  });

const upload = (key: string, bytes: Uint8Array) =>
  Effect.gen(function* uploading() {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.put(yield* signed(key, "PUT")).pipe(
      HttpClientRequest.bodyUint8Array(bytes, CONTENT_TYPE)
    );
    yield* client
      .execute(request)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.timeout(TRANSFER_TIMEOUT),
        Effect.mapError(transferFailed)
      );
  });

const digestOf = (key: string) =>
  Effect.gen(function* reading() {
    const client = yield* HttpClient.HttpClient;
    const body = yield* client
      .execute(HttpClientRequest.get(yield* signed(key, "GET")))
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((answer) => answer.arrayBuffer),
        Effect.timeout(TRANSFER_TIMEOUT),
        Effect.mapError(transferFailed)
      );
    return sha256(new Uint8Array(body));
  });

const remove = (key: string) =>
  Effect.gen(function* removing() {
    const { name } = yield* Bucket;
    yield* call(deleteObject, { bucket: name, key });
  });

/** Removes what a call leaves behind. When that fails, the hourly check removes it. */
const tidy = (key: string) =>
  remove(key).pipe(
    Effect.catch(() =>
      Effect.logWarning("a file left behind waits for the hourly check")
    )
  );

/**
 * Keeps `bytes` under a new random key, with the note in `metadata`, and answers the key once both
 * were read back: a file without its note is one every sender refuses. A signed upload takes no
 * metadata, so the file arrives under another key first and is copied from there. Whatever fails,
 * nothing stays under either key.
 */
export const keep = (file: {
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly mark: string;
  readonly metadata: ReturnType<typeof writeNote>;
}) =>
  Effect.gen(function* keeping() {
    const { name } = yield* Bucket;
    const arriving = `arriving/${randomUUID()}`;
    const key = `${folderOf(file.mark)}${randomUUID()}`;
    const settle = Effect.gen(function* settling() {
      yield* upload(arriving, file.bytes);
      yield* call(copyObject, {
        bucket: name,
        content_type: CONTENT_TYPE,
        key,
        metadata: file.metadata,
        source_bucket: name,
        source_key: arriving,
      }).pipe(Effect.mapError(storageFailed));
      const { metadata } = yield* call(headObject, { bucket: name, key }).pipe(
        Effect.mapError(storageFailed)
      );
      if (
        metadata?.[NOTE_ENTRY] !== file.metadata[NOTE_ENTRY] ||
        (yield* digestOf(key)) !== file.digest
      ) {
        return yield* new NotPut({
          explanation:
            "Storage did not keep the file and its note as they were written, so both were deleted again.",
          reason: "changed",
        });
      }
      return key;
    });
    return yield* settle.pipe(
      Effect.onError(() => tidy(key)),
      Effect.ensuring(tidy(arriving))
    );
  });

/** Deletes every file older than `hours`, and answers how many went and how many could not. */
export const deleteOlderThan = (hours: number) =>
  Effect.gen(function* clearing() {
    const oldest = (yield* Clock.currentTimeMillis) - hours * 3_600_000;
    const old = (yield* everything).filter(
      ({ last_modified }) => Date.parse(last_modified) < oldest
    );
    let deleted = 0;
    for (const { key } of old) {
      deleted += yield* remove(key).pipe(
        Effect.as(1),
        // Swallowed on purpose: one file must not keep the others, and the caller says how many are left.
        Effect.catch(() => Effect.succeed(0))
      );
    }
    return { deleted, left: old.length - deleted };
  });
