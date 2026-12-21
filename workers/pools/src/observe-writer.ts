import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";

import { Effect, Schema } from "effect";

import { writerSignals } from "./signals.ts";

const supervision = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    runSequence: Schema.Int.check(Schema.isGreaterThan(0)),
    launchOrdinal: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  })
);

// The supervisor owns predecessor validation. Only the two counters cross
// this boundary. Unverified attribution is never grounds for a restart.
export const readSupervision = (file: string | undefined) => {
  if (file === undefined) {
    return;
  }
  let counters;
  try {
    const fd = openSync(
      file,
      constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
    );
    try {
      const info = fstatSync(fd);
      if (
        !info.isFile() ||
        info.uid !== process.geteuid?.() ||
        info.nlink !== 1 ||
        info.mode % 4096 !== 0o400 ||
        info.size > 4096
      ) {
        return;
      }
      const { runSequence, launchOrdinal } = Schema.decodeUnknownSync(
        supervision
      )(readFileSync(fd, "utf-8"));
      counters = { runSequence, launchOrdinal };
    } finally {
      closeSync(fd);
    }
  } catch {
    // Missing attribution leaves both counters unknown.
  }
  return counters;
};

export const observeWriter = (file: string | undefined) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const signals = writerSignals(
        file,
        readSupervision(process.env.POOL_SUPERVISION_FILE)
      );
      // Record actual signal intent before the watchdog or runtime reacts.
      const stop = () => {
        signals.requestStop();
      };
      process.prependListener("SIGTERM", stop);
      process.prependListener("SIGINT", stop);
      return { signals, stop };
    }),
    ({ signals, stop }) =>
      Effect.promise(async () => {
        try {
          await signals.close();
        } finally {
          process.off("SIGTERM", stop);
          process.off("SIGINT", stop);
        }
      })
  ).pipe(Effect.map(({ signals }) => signals));
