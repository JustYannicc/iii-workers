import type { ServerResponse } from "node:http";

import { Config, Data, Effect } from "effect";

const SMALL_DOWNLOAD = 256 * 1024;

class InvalidDownloadLimit extends Data.TaggedError("InvalidDownloadLimit")<{
  readonly message: string;
}> {}

const positive = (
  key: string,
  fallback: number,
  maximum = Number.MAX_SAFE_INTEGER
) =>
  Effect.gen(function* readLimit() {
    const value = yield* Config.Int(key).pipe(Config.withDefault(fallback));
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
      return yield* new InvalidDownloadLimit({
        message: `${key} must be between 1 and ${maximum}.`,
      });
    }
    return value;
  });

export const downloadLimits = Effect.gen(function* downloadLimits() {
  return {
    count: yield* positive("CAPTURE_MAX_DOWNLOADS", 6),
    bytes: yield* positive("CAPTURE_MAX_DOWNLOAD_BYTES", 512 * 1024 * 1024),
    lifetimeMs:
      1000 * (yield* positive("CAPTURE_DOWNLOAD_SECONDS", 600, 2_147_483)),
  };
});

// One pool per listener. Count the whole encoded body above 256 KiB, and
// reserve a WAV from its stored length before requesting any audio bytes.
export const downloads = (limits: Effect.Success<typeof downloadLimits>) => {
  let count = 0;
  let bytes = 0;

  return (res: ServerResponse) => {
    let held = 0;
    let finished = false;
    let cleaned = false;
    const deadline = setTimeout(() => {
      res.destroy();
    }, limits.lifetimeMs);

    // A WAV can outlive the handler. A file can outlive the socket until
    // the response finalizer closes it. Return capacity only after both.
    const release = () => {
      if (finished && cleaned && held > 0) {
        count -= 1;
        bytes -= held;
        held = 0;
      }
    };
    const finish = () => {
      finished = true;
      clearTimeout(deadline);
      release();
    };
    res.once("finish", finish);

    return {
      finish,
      reserve: (size: number) => {
        if (finished || cleaned || !Number.isSafeInteger(size) || size < 0) {
          return false;
        }
        if (size <= SMALL_DOWNLOAD || size <= held) {
          return true;
        }
        const growth = size - held;
        if (
          (held === 0 && count >= limits.count) ||
          growth > limits.bytes - bytes
        ) {
          return false;
        }
        if (held === 0) {
          count += 1;
        }
        bytes += growth;
        held = size;
        return true;
      },
      cleaned() {
        cleaned = true;
        release();
      },
    };
  };
};
