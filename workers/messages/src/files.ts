// Files go through iii's storage worker, never through a call's arguments or answer: a write names
// a file by its bucket, key and etag, and messages::attachments::get puts what someone sent into a
// bucket and says where. The hub moves the bytes between storage and a backend, which takes and
// gives them base64. Storage takes and gives at most 10 MiB in one call through the engine
// (storage::putObject, storage::getObject), which bounds mostFileMegabytes. Which buckets are
// read and written is the hub's environment (environment.ts); storage.ts holds the calls.
import { createHash } from "node:crypto";

import { Effect, Option } from "effect";
import { call } from "iii-effect";
import { getObject, headObject, putObject } from "iii-effect-adapters/storage";

import { mayRead, reader, switchOf, unchecked } from "./agents.ts";
import type { NetworkSwitch } from "./agents.ts";
import { ATTACHMENTS_BUCKET, Buckets, FILE_BUCKETS } from "./environment.ts";
import { Refused } from "./model.ts";
import type { FileShown, StoredFile } from "./operations.ts";
import { note } from "./route.ts";
import { settings } from "./settings.ts";
import { differs, differsExactly } from "./shown.ts";
import { refusedBy, STORAGE } from "./storage.ts";

/** Where messages::attachments::get puts files in its bucket; the sweep deletes nothing else. */
export const ATTACHMENTS = "attachments/";

/**
 * The folder of a received file says which switch its network is under, so what storage has of it
 * can be refused later. By the network a switch names; `other` for those under the last one.
 */
const FOLDERS = {
  otherNetworks: "other",
  signal: "signal",
  telegram: "telegram",
  whatsapp: "whatsapp",
  x: "x",
} as const satisfies Record<NetworkSwitch, string>;
/** The network each folder stands for, in the words a refusal names. */
const NETWORK_IN: ReadonlyMap<string, string> = new Map([
  [
    FOLDERS.otherNetworks,
    "networks other than WhatsApp, X, Signal and Telegram",
  ],
  [FOLDERS.signal, "Signal"],
  [FOLDERS.telegram, "Telegram"],
  [FOLDERS.whatsapp, "WhatsApp"],
  [FOLDERS.x, "X"],
]);

const MIB = 1_048_576;

const bytesIn = (megabytes: number) => megabytes * MIB;

/** The most bytes the hub moves between storage and a backend. */
export const mostBytes = settings.get.pipe(
  Effect.map(({ mostFileMegabytes }) => bytesIn(mostFileMegabytes))
);

const tooLarge = (size: number, most: number) =>
  new Refused({
    backend: STORAGE,
    reason: `the file is ${size} bytes, more than the ${most} the hub moves (setting mostFileMegabytes)`,
  });

/** The bucket a write may send a file from, refused unless the hub's environment names it. */
const sendable = (bucket: string) =>
  Effect.gen(function* checking() {
    const { sendFrom } = yield* Buckets;
    if (sendFrom.includes(bucket)) {
      return bucket;
    }
    return yield* new Refused({
      backend: STORAGE,
      reason:
        sendFrom.length === 0
          ? `no bucket is named to send files from: whoever runs the engine lists them in ${FILE_BUCKETS}, in the hub's environment`
          : `that bucket is not one files are sent from: whoever runs the engine lists them in ${FILE_BUCKETS}, in the hub's environment`,
    });
  });

/**
 * What storage has for a file a write may send: its version, type and size, from a bucket the
 * hub's environment names and no larger than mostFileMegabytes, so a write of it is not refused
 * for either. Reads nothing but the object's metadata.
 */
export const fileIn = (file: typeof StoredFile.Type) =>
  Effect.gen(function* looking() {
    yield* sendable(file.bucket);
    const head = yield* call(headObject, file).pipe(Effect.mapError(refusedBy));
    const most = yield* mostBytes;
    if (head.size > most) {
      return yield* tooLarge(head.size, most);
    }
    return {
      file: { ...file, etag: head.etag },
      mime_type: head.content_type,
      size_bytes: head.size,
    };
  });

/** Segments a storage may read as another key than the one written. */
const ODD = new Set(["", ".", ".."]);

/**
 * Refuses what storage has of a file received on a network closed to the call. A received file
 * whose folder names no network (the hub did not know it when it was fetched) is refused too; a
 * file that messages::attachments::get did not put there is no chat's, and passes.
 */
export const mayReadFile = ({ bucket, key }: typeof StoredFile.Type) =>
  Effect.gen(function* checking() {
    const { attachments } = yield* Buckets;
    const segments = key.split("/");
    const received =
      Option.contains(attachments, bucket) &&
      (key.startsWith(ATTACHMENTS) || segments.some((each) => ODD.has(each)));
    if ((yield* reader).all || !received) {
      return;
    }
    const [, folder = "", ...file] = segments;
    const named = file.length === 1 ? NETWORK_IN.get(folder) : undefined;
    yield* named === undefined
      ? unchecked("fetch it again with messages::attachments::get")
      : mayRead(named);
  });

/**
 * The bytes of a file a write sends, as a backend takes them: only from a bucket the hub's
 * environment names, only up to mostFileMegabytes, and only when storage has it at the etag, type
 * and size the call carries, before and while it is read, so the file sent is the one the person
 * approved. `field` names it in a refusal; the message holds the bucket and key only.
 */
export const bytesOf = (shown: typeof FileShown.Type, field: string) =>
  Effect.gen(function* reading() {
    const most = yield* mostBytes;
    const { bucket, etag, key } = shown.file;
    const where = { bucket, key };
    const id = `${bucket}/${key}`;
    yield* sendable(bucket);
    // A file received on a network closed to the call would leave it for another chat, and what
    // storage has in place of a wrong etag, type or size would be said below.
    yield* mayReadFile(shown.file);
    // A file said to be too large is refused before it is read.
    if (shown.size_bytes > most) {
      return yield* tooLarge(shown.size_bytes, most);
    }
    const head = yield* call(headObject, where).pipe(
      Effect.mapError(refusedBy)
    );
    // An etag is opaque: compared exactly, case included.
    yield* differsExactly(id, `${field}.file.etag`, etag, head.etag);
    yield* differs(
      id,
      `${field}.mime_type`,
      shown.mime_type,
      head.content_type
    );
    yield* differs(
      id,
      `${field}.size_bytes`,
      String(shown.size_bytes),
      String(head.size)
    );
    // Another object put under the key between the look and the read has another etag.
    const read = yield* call(getObject, where).pipe(Effect.mapError(refusedBy));
    yield* differsExactly(id, `${field}.file.etag`, etag, read.etag);
    // The same etag is the same bytes; the size is checked again so a storage that answers another
    // etag scheme still sends nothing but the size approved.
    const size = Buffer.byteLength(read.body_base64, "base64");
    yield* differs(
      id,
      `${field}.size_bytes`,
      String(shown.size_bytes),
      String(size)
    );
    yield* note({ file_bytes: size, file_type: shown.mime_type });
    return {
      base64: read.body_base64,
      file_name: shown.file_name,
      mime_type: shown.mime_type,
    };
  });

/** The bucket messages::attachments::get puts files into, refused when none is named. */
export const attachmentsBucket = Effect.gen(function* naming() {
  const { attachments } = yield* Buckets;
  if (Option.isNone(attachments)) {
    return yield* new Refused({
      backend: STORAGE,
      reason: `no bucket is named for received files: whoever runs the engine names one in ${ATTACHMENTS_BUCKET}, in the hub's environment`,
    });
  }
  return attachments.value;
});

/**
 * Puts a file a backend handed over into `bucket` and says where, at which etag, with the type
 * and size storage now has. Its key comes from the attachment's id, under its network's folder
 * when the hub knows the network, so fetching the same attachment again replaces it.
 */
export const keep = (
  bucket: string,
  attachment: string,
  fetched: { readonly base64: string; readonly mime_type?: string },
  network?: string
) =>
  Effect.gen(function* keeping() {
    const folder =
      network === undefined ? "" : `${FOLDERS[switchOf(network)]}/`;
    const key = `${ATTACHMENTS}${folder}${createHash("sha256").update(attachment).digest("hex")}`;
    const content_type = fetched.mime_type ?? "application/octet-stream";
    const put = yield* call(putObject, {
      body_base64: fetched.base64,
      bucket,
      content_type,
      key,
    }).pipe(Effect.mapError(refusedBy));
    return {
      file: { bucket, etag: put.etag, key },
      mime_type: content_type,
      size_bytes: put.size,
    };
  });
