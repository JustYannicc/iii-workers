// The registry forgets the cached PNG and invalidates any download for that registration.
// A new registration can have the same id and page as the old one.
import { Effect, Schema, Semaphore } from "effect";

import { collection } from "./records.ts";

export const icons = collection(
  "connect.site-icons",
  Schema.Struct({
    page: Schema.String,
    png_base64: Schema.String.check(Schema.isMaxLength(43_692)),
  })
);

interface Refresh {
  readonly lock: Semaphore.Semaphore;
  readonly page: string;
  removed: boolean;
}

const active = new Map<string, Refresh>();
const downloads = Semaphore.makeUnsafe(4);

export const clearSiteIcon = (id: string) =>
  Effect.suspend(() => {
    const job = active.get(id);
    if (job) {
      job.removed = true;
    }
    return icons.remove(id);
  });

// Like the registration lock, these belong to the single Connect process. A changed page
// queues behind the old download. Only the newest request may start or commit its answer.
export const refreshOnce = <E, R>(
  id: string,
  page: string,
  run: (current: () => boolean) => Effect.Effect<void, E, R>
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const before = active.get(id);
      if (before?.page === page && !before.removed) {
        return;
      }
      const job = {
        lock: before?.lock ?? Semaphore.makeUnsafe(1),
        page,
        removed: false,
      };
      active.set(id, job);
      return job;
    }),
    (job) => {
      if (!job) {
        return Effect.void;
      }
      const current = () => active.get(id) === job && !job.removed;
      return Effect.suspend(() =>
        current() ? run(current) : Effect.void
      ).pipe(
        Semaphore.withPermits(downloads, 1),
        Semaphore.withPermits(job.lock, 1)
      );
    },
    (job) =>
      Effect.sync(() => {
        if (job && active.get(id) === job) {
          active.delete(id);
        }
      })
  );
