// A workout's route goes into iii's storage worker, not into the answer: a TCX document of a long
// run is megabytes of positions, and an answer is read by whoever called. The route is kept at
// `routes/<random uuid>.tcx`, so its key names neither the account nor the workout, in the bucket
// the worker's environment names (GOOGLE_HEALTH_ROUTE_BUCKET, `google-health` unless set): which
// bucket a file goes into belongs to the machine, never to a setting any caller can change.
// Whoever can read that bucket can read the route, and it stays there until someone deletes it.
import { randomUUID } from "node:crypto";

import { ServiceUnavailable } from "connect/contracts";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { RouteTooLarge } from "./failures.ts";

/** The most bytes iii's storage worker takes in one putObject: 10 MiB, decoded. */
export const MAX_ROUTE_BYTES = 10 * 1024 * 1024;

/** Write a small object, its body base64 (iii's storage worker, up to 10 MiB decoded). */
export const putObject = defineFunction({
  description: "Write a small object (iii's storage worker).",
  id: "storage::putObject",
  input: Schema.Struct({
    body: Schema.String,
    bucket: Schema.String,
    content_type: Schema.String,
    key: Schema.String,
  }),
  output: Schema.Struct({ etag: Schema.optionalKey(Schema.String) }),
});

/** The bucket routes go into: GOOGLE_HEALTH_ROUTE_BUCKET, else `google-health`. */
export const routeBucket = () => {
  const named = process.env.GOOGLE_HEALTH_ROUTE_BUCKET;
  return named === undefined || named === "" ? "google-health" : named;
};

/** A new route's key: random, so it names neither the account nor the workout. */
export const routeKey = () => `routes/${randomUUID()}.tcx`;

/**
 * Put a route into storage. One over 10 MiB is refused before anything is sent (RouteTooLarge);
 * a storage worker that is missing or refuses is ServiceUnavailable.
 */
export const keepRoute = (bucket: string, key: string, tcx: string) =>
  Effect.gen(function* keeping() {
    const bytes = Buffer.from(tcx, "utf-8");
    if (bytes.length > MAX_ROUTE_BYTES) {
      return yield* new RouteTooLarge({
        bytes: bytes.length,
        limit_bytes: MAX_ROUTE_BYTES,
        reason: `The route is ${bytes.length} bytes, over the ${MAX_ROUTE_BYTES} (10 MiB) iii's storage worker takes in one call; nothing was kept.`,
      });
    }
    return yield* call(putObject, {
      body: bytes.toString("base64"),
      bucket,
      content_type: "application/vnd.garmin.tcx+xml",
      key,
    }).pipe(
      Effect.mapError(
        (failed) =>
          new ServiceUnavailable({
            // The failure's kind only: never the route, nor where it was going.
            reason: `iii's storage worker did not keep the route (${failed._tag}); it must run with the bucket GOOGLE_HEALTH_ROUTE_BUCKET names (google-health unless set).`,
            service: "storage",
          })
      )
    );
  });
