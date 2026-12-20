// The registration stamp lives on the same state record as the description. The public
// Service schema neither accepts a caller's stamp nor exposes it through the service kit.
import { randomUUID } from "node:crypto";

import { Effect, Option, Schema, Semaphore } from "effect";

import { Service } from "./contracts.ts";
import { collection } from "./records.ts";
import { registering } from "./registering.ts";

const Registered = Schema.Struct({
  ...Service.fields,
  icon_registration: Schema.optionalKey(Schema.NonEmptyString),
});
const SCOPE = "connect.services";
export const registrations = collection(SCOPE, Registered);

// Older descriptions have no stamp. Add only that field, preserving fields this version
// of Connect does not know, even inside the service's API and sign-in descriptions.
const original = collection(
  SCOPE,
  Schema.Record(Schema.String, Schema.Unknown)
);
export const stampEarlier = (id: string) =>
  Effect.gen(function* stampDescription() {
    const registration = randomUUID();
    const stamped = yield* original.modify(id, (stored) =>
      stored.id === id && stored.icon_registration === undefined
        ? Option.some({ ...stored, icon_registration: registration })
        : Option.none()
    );
    return Option.isSome(stamped) ? registration : undefined;
  });

// A repeated registration keeps the last good icon. After removal the next description
// always gets a fresh stamp, even if cleanup failed and the id and page are identical.
export const storeRegistration = (id: string, service: Service) =>
  Effect.gen(function* storeDescription() {
    const previous = Option.getOrUndefined(yield* registrations.get(id));
    yield* registrations.set(id, {
      ...service,
      icon_registration: previous?.icon_registration ?? randomUUID(),
    });
  });

export const icons = collection(
  "connect.site-icons",
  Schema.Struct({
    registration: Schema.NonEmptyString,
    page: Schema.String,
    png_base64: Schema.String.check(Schema.isMaxLength(43_692)),
  })
);

export interface Target {
  readonly site: URL;
  readonly registration: string;
}

interface Refresh extends Target {
  readonly lock: Semaphore.Semaphore;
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
    return icons
      .remove(id)
      .pipe(
        Effect.catchCause(() =>
          Effect.logWarning(`Could not clear the site icon for ${id}`)
        )
      );
  });

// Both cron and registration resolve the current description and reserve its slot under
// one lock. Only the reservation holds the lock, never the wait for a slot or a download.
export const refreshOnce = <E, R, R2>(
  id: string,
  resolve: Effect.Effect<Target | undefined, never, R2>,
  run: (target: Target, current: () => boolean) => Effect.Effect<void, E, R>
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* reserve() {
      const target = yield* resolve;
      if (!target) {
        return;
      }
      const before = active.get(id);
      if (
        before?.site.href === target.site.href &&
        before.registration === target.registration &&
        !before.removed
      ) {
        return;
      }
      const job = {
        ...target,
        lock: before?.lock ?? Semaphore.makeUnsafe(1),
        removed: false,
      };
      active.set(id, job);
      return job;
    }).pipe(registering),
    (job) => {
      if (!job) {
        return Effect.void;
      }
      const current = () => active.get(id) === job && !job.removed;
      return Effect.suspend(() =>
        current() ? run(job, current) : Effect.void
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
