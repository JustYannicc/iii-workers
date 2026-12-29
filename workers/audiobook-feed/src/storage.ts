// The files live in iii's storage worker; this worker never holds a book. A podcast app's request
// for audio is answered by streaming from a signed GET on storage's own listener, passing the
// app's Range on, so seeking works and nothing is read whole.
import { Effect } from "effect";
import { call } from "iii-effect";
import { headObject, presignUrl } from "iii-effect-adapters/storage";
import { isNotInStorage } from "iii-effect-adapters/storage-error";

// The storage worker's functions, as far as this worker uses them
// (https://github.com/iii-hq/workers/tree/main/storage).
/** Whether storage has an object: `unknown` when it did not answer, or did not say. */
export const isInStorage = (bucket: string, key: string) =>
  call(headObject, { bucket, key }).pipe(
    Effect.match({
      onFailure: (failed) =>
        isNotInStorage(failed) ? ("missing" as const) : ("unknown" as const),
      onSuccess: () => "there" as const,
    })
  );

/** A signed GET of an object, good for a minute: long enough to start a transfer. */
export const signedGet = (bucket: string, key: string) =>
  call(presignUrl, { bucket, expires_in_seconds: 60, key, method: "GET" }).pipe(
    Effect.map(({ url }) => url)
  );

/** The headers of storage's answer a podcast app needs, passed on as they are. */
export const PASSED = [
  "accept-ranges",
  "content-length",
  "content-range",
  "content-type",
  "etag",
  "last-modified",
] as const;
