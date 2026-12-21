import { Effect } from "effect";

import { writerSignals } from "./signals.ts";
import { readLaunch } from "./supervision.ts";

// Observations contain the counters alone. Startup separately requires a
// valid launch file before it can acquire the lease.
export const readSupervision = (file: string | undefined) => {
  if (file === undefined) {
    return;
  }
  let counters;
  try {
    const { runSequence, launchOrdinal } = readLaunch(file);
    counters = { runSequence, launchOrdinal };
  } catch {
    // Leave attribution unknown when no observation can be verified.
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
