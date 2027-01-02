import { Effect, Semaphore } from "effect";
import { callerIs, implement, isObserved, raise } from "iii-effect";

import {
  CaptureError,
  get,
  keep,
  list,
  put,
  saved,
  search as searchContract,
  status,
  transcriptionMoved,
} from "./contracts.ts";
import type { Item } from "./contracts.ts";
import { WakeTitles } from "./enrichment.ts";
import { isCursor, walk } from "./pages.ts";
import { wordsOf } from "./search.ts";
import type { Recording } from "./spool.ts";
import { detail, recent, save, storageUsage } from "./store.ts";
import { voice, WakeTranscription } from "./transcription.ts";
import {
  audioSeconds,
  maxInline,
  maxShared,
  validId,
  validItem,
} from "./validation.ts";

export const storageFailure = (error: {
  readonly reason: "conflict" | "missing" | "unavailable" | "too_large";
}) => new CaptureError({ reason: error.reason });
const invalid = () => new CaptureError({ reason: "invalid" });

export const accept = (
  item: Item,
  bytes?: Buffer | Recording,
  pictures: readonly Buffer[] = []
) =>
  Effect.gen(function* acceptCapture() {
    if (
      !validItem(item) ||
      (item.audio === "wav") !== (bytes !== undefined) ||
      (item.pictures?.length ?? 0) !== pictures.length
    ) {
      return yield* invalid();
    }
    const seconds =
      bytes === undefined
        ? undefined
        : yield* Effect.tryPromise({
            try: async () => await audioSeconds(bytes),
            catch: () => new CaptureError({ reason: "unavailable" }),
          });
    if (bytes !== undefined && seconds === undefined) {
      return yield* invalid();
    }
    const result = yield* save(item, bytes, seconds, pictures).pipe(
      Effect.mapError(storageFailure)
    );
    if (result.created) {
      yield* yield* WakeTitles;
      if (item.audio === "wav") {
        yield* yield* WakeTranscription;
      }
    }
    if (result.created && (yield* isObserved(saved))) {
      yield* raise(saved, { id: item.id }, { timeout: "2 seconds" }).pipe(
        Effect.catch(() =>
          Effect.logWarning("The saved capture event was not confirmed.")
        )
      );
    }
    return result;
  });

export const putLive = implement(put, ({ item, wavBase64 }) =>
  Effect.gen(function* putCapture() {
    if (wavBase64 === undefined) {
      return yield* accept(item);
    }
    if (wavBase64.length > Math.ceil(maxInline / 3) * 4) {
      return yield* new CaptureError({ reason: "too_large" });
    }
    const bytes = Buffer.from(wavBase64, "base64");
    if (bytes.length > maxInline || bytes.toString("base64") !== wavBase64) {
      return yield* invalid();
    }
    return yield* accept(item, bytes);
  })
);

/** The worker that signs in the person's phones and passes on what they share. */
const PHONES = "identity";

export const keepLive = implement(keep, ({ createdAt, id, quote, text }) =>
  Effect.gen(function* keepShared() {
    if (!(yield* callerIs((worker) => worker === PHONES))) {
      return yield* new CaptureError({ reason: "refused" });
    }
    const words = [text, quote ?? ""];
    // Half a character would be stored as another one, and a retry would then be a conflict.
    if (!words.every((part) => part.isWellFormed())) {
      return yield* invalid();
    }
    if (Buffer.byteLength(words.join("")) > maxShared) {
      return yield* new CaptureError({ reason: "too_large" });
    }
    const item = { audio: "", createdAt, id, source: "android", text } as const;
    return yield* accept(quote === undefined ? item : { ...item, quote });
  })
);

export const getLive = implement(get, ({ id }) =>
  validId(id)
    ? detail(id).pipe(Effect.mapError(storageFailure))
    : Effect.fail(invalid())
);

export const listLive = implement(list, () =>
  recent().pipe(Effect.mapError(storageFailure))
);

// Each one can read hundreds of notes, and several agents may search at once.
const searching = Semaphore.makeUnsafe(2);

export const searchLive = implement(
  searchContract,
  ({ before = "", from, limit = 20, query = "", to }) => {
    const start = from === undefined ? undefined : Date.parse(from);
    const end = to === undefined ? undefined : Date.parse(to);
    const words = wordsOf(query);
    return (before === "" || isCursor(before)) &&
      !Number.isNaN(start) &&
      !Number.isNaN(end)
      ? searching
          .withPermit(walk({ before, from: start, limit, to: end, words }))
          .pipe(Effect.mapError(storageFailure))
      : Effect.fail(invalid());
  }
);

export const statusLive = implement(status, ({ includeStorage }) =>
  Effect.gen(function* captureStatus() {
    const capabilities = { protocol: 1, voice: voice.id };
    if (includeStorage !== true) {
      return capabilities;
    }
    const storage = yield* storageUsage.pipe(Effect.mapError(storageFailure));
    return { ...capabilities, storage };
  })
);

export const savedLive = implement(saved, (event) => Effect.succeed(event));

export const transcriptionMovedLive = implement(transcriptionMoved, (event) =>
  Effect.succeed(event)
);
