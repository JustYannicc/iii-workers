// Pictures go through iii's storage worker: each upload gets an unpredictable key, the layer
// checks what arrived, and callers ask the layer for a short-lived link when they need one.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";
import { stateGet, stateKeys, stateSet, stateTake } from "iii-effect/state";

import { Refused, Unavailable } from "./contracts/errors.ts";

/** Every picture this worker stores is under this prefix. */
export const PICTURES_PREFIX = "pictures/";

/** The storage worker's presignUrl, as far as this worker uses it (iii's storage worker 0.2). */
export const presignUrl = defineFunction({
  description: "A signed address for one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    bucket: Schema.String,
    content_type: Schema.optionalKey(Schema.String),
    expires_in_seconds: Schema.Int,
    key: Schema.String,
    method: Schema.Literals(["GET", "PUT"]),
  }),
  output: Schema.Struct({ expires_at: Schema.String, url: Schema.String }),
});

export const headObject = defineFunction({
  description: "An object's size and type (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({
    content_type: Schema.String,
    last_modified: Schema.String,
    size: Schema.Int,
  }),
});

export const deleteObject = defineFunction({
  description: "Delete an object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

const UPLOAD_SECONDS = 60;
const PICTURE_SCOPE = "home";
export const PICTURE_RECORD_PREFIX = "home-picture:";
const PictureKey = Schema.String.check(
  Schema.isPattern(
    /^pictures\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  )
);
const PictureRecord = Schema.Struct({
  bucket: Schema.String,
  // The entity pictured; a record from before it was kept has none.
  entity: Schema.optionalKey(Schema.String),
  key: PictureKey,
  putAt: Schema.Int,
});

const unavailable = (error: CallFailed) =>
  new Unavailable({
    reason:
      error.code === "function_not_found"
        ? "iii's storage worker is not on this engine; home::image needs it (iii call compose::add worker=storage)"
        : `iii's storage worker answered ${error.code}: ${error.message}`,
  });

const stateUnavailable = (_error: CallFailed) =>
  new Unavailable({ reason: "iii's state worker could not track the picture" });

const pictureRecordSlot = (key: string) => `${PICTURE_RECORD_PREFIX}${key}`;

const readPictureRecord = (key: string) =>
  call(stateGet, { key: pictureRecordSlot(key), scope: PICTURE_SCOPE }).pipe(
    Effect.map((stored) => Schema.decodeUnknownOption(PictureRecord)(stored)),
    Effect.mapError(stateUnavailable)
  );

/** Keep the location and the time this worker handed it to the backend in its own state scope. */
export const recordPicture = (object: {
  readonly bucket: string;
  readonly entity: string;
  readonly key: string;
  readonly putAt: number;
}) =>
  call(stateSet, {
    key: pictureRecordSlot(object.key),
    scope: PICTURE_SCOPE,
    value: {
      bucket: object.bucket,
      entity: object.entity,
      key: object.key,
      putAt: object.putAt,
    },
  }).pipe(Effect.mapError(stateUnavailable), Effect.asVoid);

const forgetPicture = (key: string) =>
  call(stateTake, { key: pictureRecordSlot(key), scope: PICTURE_SCOPE }).pipe(
    Effect.mapError(stateUnavailable),
    Effect.asVoid
  );

/** Remove a failed picture and its record; a failed delete leaves the record for the next sweep. */
export const discardPicture = (object: {
  readonly bucket: string;
  readonly key: string;
}) => removePicture(object).pipe(Effect.andThen(forgetPicture(object.key)));

/** One unpredictable object location per picture call. */
export const pictureObject = (bucket: string) => ({
  bucket,
  key: `${PICTURES_PREFIX}${randomUUID()}`,
});

// The picture types storage takes from a backend: a PUT is signed for one type, so the backend,
// which alone knows its picture's type, gets one address per type and uses the one that fits.
export const PICTURE_TYPES = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
} as const;

const signPut = (
  object: { readonly bucket: string; readonly key: string },
  contentType: string
) =>
  call(presignUrl, {
    bucket: object.bucket,
    content_type: contentType,
    expires_in_seconds: UPLOAD_SECONDS,
    key: object.key,
    method: "PUT",
  }).pipe(
    Effect.map(({ url }) => url),
    Effect.mapError(unavailable)
  );

/** Signed addresses to put a picture at, one for each type storage takes, for one upload. */
export const uploadTo = (object: {
  readonly bucket: string;
  readonly key: string;
}) =>
  Effect.all(
    {
      gif: signPut(object, PICTURE_TYPES.gif),
      jpeg: signPut(object, PICTURE_TYPES.jpeg),
      png: signPut(object, PICTURE_TYPES.png),
      webp: signPut(object, PICTURE_TYPES.webp),
    },
    { concurrency: "unbounded" }
  );

/** The stored object's type, size and modification time. */
export const inspectPicture = (object: {
  readonly bucket: string;
  readonly key: string;
}) =>
  call(headObject, { bucket: object.bucket, key: object.key }).pipe(
    Effect.mapError(unavailable)
  );

/** Remove a stored picture. */
export const removePicture = (object: {
  readonly bucket: string;
  readonly key: string;
}) =>
  call(deleteObject, { bucket: object.bucket, key: object.key }).pipe(
    Effect.mapError(unavailable)
  );

/** Delete only expired picture keys in this worker's state, then remove their records. */
export const sweepPictures = (minutes: number) =>
  Effect.gen(function* sweep() {
    const cutoff = (yield* Clock.currentTimeMillis) - minutes * 60_000;
    const { keys } = yield* call(stateKeys, { scope: PICTURE_SCOPE }).pipe(
      Effect.mapError(stateUnavailable)
    );
    for (const slot of keys) {
      if (!slot.startsWith(PICTURE_RECORD_PREFIX)) {
        continue;
      }
      const key = slot.slice(PICTURE_RECORD_PREFIX.length);
      if (!Schema.is(PictureKey)(key)) {
        yield* call(stateTake, { key: slot, scope: PICTURE_SCOPE }).pipe(
          Effect.mapError(stateUnavailable)
        );
        continue;
      }
      const record = yield* readPictureRecord(key);
      if (Option.isNone(record)) {
        yield* call(stateTake, { key: slot, scope: PICTURE_SCOPE }).pipe(
          Effect.mapError(stateUnavailable)
        );
        continue;
      }
      if (record.value.key !== key) {
        yield* call(stateTake, { key: slot, scope: PICTURE_SCOPE }).pipe(
          Effect.mapError(stateUnavailable)
        );
        continue;
      }
      if (record.value.putAt < cutoff) {
        yield* removePicture({ bucket: record.value.bucket, key });
        yield* forgetPicture(key);
      }
    }
  });

/** A signed address to read one stored picture, good for the setting's minutes. */
export const readFrom = (object: {
  readonly bucket: string;
  readonly key: string;
  readonly minutes: number;
}) =>
  call(presignUrl, {
    bucket: object.bucket,
    expires_in_seconds: object.minutes * 60,
    key: object.key,
    method: "GET",
  }).pipe(Effect.mapError(unavailable));

/** Refuse keys outside the random picture-key format without saying which key was rejected. */
export const requirePictureKey = (key: string) =>
  Schema.is(PictureKey)(key)
    ? Effect.void
    : Effect.fail(
        new Refused({
          reason: "the key must name a picture recorded by home",
        })
      );

/** The record, when this worker put the key and the picture is still within its lifetime. */
export const recordedPicture = (key: string, minutes: number) =>
  Effect.gen(function* recorded() {
    yield* requirePictureKey(key);
    const record = yield* readPictureRecord(key);
    if (Option.isNone(record) || record.value.key !== key) {
      return yield* new Refused({
        reason: "the key does not name a recorded picture",
      });
    }
    const cutoff = (yield* Clock.currentTimeMillis) - minutes * 60_000;
    if (record.value.putAt < cutoff) {
      return yield* new Refused({
        reason: "the key does not name a recorded picture",
      });
    }
    return record.value;
  });

/** Why a stored file could not be signed, without storage's own message: it may quote the key. */
const storedUnavailable = (error: CallFailed) =>
  new Unavailable({
    reason:
      error.code === "function_not_found"
        ? "iii's storage worker is not on this engine; home::media::play-from-storage needs it (iii call compose::add worker=storage)"
        : `iii's storage worker could not sign a link to the file (${error.code})`,
  });

/**
 * A signed address to read one stored file for a player, good for `minutes`. Storage's own message
 * is left out of the failure: it may quote the key.
 */
export const signedForPlayer = (object: {
  readonly bucket: string;
  readonly key: string;
  readonly minutes: number;
}) =>
  call(presignUrl, {
    bucket: object.bucket,
    expires_in_seconds: object.minutes * 60,
    key: object.key,
    method: "GET",
  }).pipe(Effect.mapError(storedUnavailable));
