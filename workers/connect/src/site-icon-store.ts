// A small, per-service record alongside the description. A failed lookup never replaces it.
import { Context, Deferred, Effect, Option, Predicate } from "effect";
import type { Fiber } from "effect";
import { constUndefined } from "effect/Function";
import { createLogger } from "evlog";
import { withLogger } from "evlog/effect";
import { call, EvlogLogger, implement, raise } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { logoOf, SERVICES } from "service-logos";

import manifest from "../package.json" with { type: "json" };
import { services } from "./accounts.ts";
import { workersList } from "./callees.ts";
import { listSiteIcons, siteIconsChanged } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { declaredFor, heldBack } from "./declared-entries.ts";
import { registering } from "./registering.ts";
import { settings } from "./settings.ts";
import {
  icons,
  refreshOnce,
  registrations,
  stampEarlier,
} from "./site-icon-records.ts";
import type { Target } from "./site-icon-records.ts";
import { cataloguePage, findIcon, vendorPage } from "./site-icons.ts";
import { stepServices } from "./steps-records.ts";

const uncovered = Effect.fnUntraced(function* uncovered(service: Service) {
  const logo = (yield* declaredFor(service.id))?.entry.logo;
  const named =
    Predicate.isString(logo) && Object.hasOwn(SERVICES, logo)
      ? logo
      : undefined;
  if (
    logoOf(service.id).kind === "icon" ||
    (named !== undefined && logoOf(named).kind === "icon")
  ) {
    return;
  }
  return (
    (named === undefined ? undefined : cataloguePage(named)) ??
    vendorPage(service)
  );
});

// A row with no description here (one signed in by its worker's steps, or an app with a key of its
// own) can wear a site icon too, from the page service-logos names for its id.
const CATALOGUE = "service-logos";

export const siteIconsChangedLive = implement(siteIconsChanged, () =>
  Effect.succeed({})
);

const targetOf = (id: string) =>
  Effect.gen(function* currentTarget() {
    const record = Option.getOrUndefined(yield* registrations.get(id));
    if (!record) {
      const page = cataloguePage(id);
      return page && { site: page, registration: CATALOGUE };
    }
    const site = yield* uncovered(record);
    if (!site) {
      return;
    }
    const registration = record.icon_registration ?? (yield* stampEarlier(id));
    if (registration === undefined) {
      return;
    }
    return { site, registration };
  });

const matches = (id: string, page: string, registration: string) =>
  Effect.gen(function* stillRegistered() {
    const record = Option.getOrUndefined(yield* registrations.get(id));
    if (!record) {
      return registration === CATALOGUE && cataloguePage(id)?.href === page;
    }
    return (
      record.icon_registration === registration &&
      (yield* uncovered(record))?.href === page
    );
  });

// Compare and write under the same lock as registration, removal and suite replacement.
// All web, resize and notification calls stay outside it.
const save = (
  id: string,
  { site, registration }: Target,
  png: string,
  current: () => boolean
) =>
  Effect.gen(function* saveIfCurrent() {
    if (!current() || !(yield* matches(id, site.href, registration))) {
      return false;
    }
    yield* icons.set(id, { page: site.href, registration, png_base64: png });
    return true;
  }).pipe(registering);

const refresh = (id: string) =>
  refreshOnce(id, targetOf(id), (target, current) =>
    Effect.gen(function* download() {
      const log = yield* EvlogLogger;
      log.set({ site_icon: { service: id, requests: 0 } });
      const png = yield* findIcon(target.site, yield* settings.get);
      const saved = png !== null && (yield* save(id, target, png, current));
      log.set({ site_icon: { saved } });
      if (saved) {
        yield* raise(siteIconsChanged, {}).pipe(
          Effect.catch(() =>
            Effect.logWarning("Could not announce a saved site icon")
          )
        );
      }
    })
  ).pipe(
    Effect.catchCause(() => Effect.logWarning("Could not refresh a site icon"))
  );

// Tests can join this registration's job even before it reserves a download.
export const RegisteredIconJob = Context.Reference<
  Deferred.Deferred<Fiber.Fiber<void>> | undefined
>("connect/RegisteredIconJob", { defaultValue: constUndefined });

// This cache fill outlives the registration call. The next registration or cron can retry it.
export const fetchRegisteredIcon = (service: Service) =>
  Effect.gen(function* startRefresh() {
    const job = yield* refresh(service.id).pipe(
      withLogger("connect.site-icon"),
      Effect.forkDetach
    );
    const observer = yield* RegisteredIconJob;
    if (observer) {
      yield* Deferred.succeed(observer, job);
    }
    return job;
  });

/** The ids of the rows without a description that a site icon is looked for. */
const rowsWithout = Effect.fnUntraced(function* rowsWithout(
  described: ReadonlySet<string>
) {
  const steps = yield* stepServices.list;
  const { workers } = yield* call(workersList, {}).pipe(
    Effect.catch(() =>
      Effect.logWarning("Could not list the workers to refresh icons for").pipe(
        Effect.as({ workers: [] })
      )
    )
  );
  const ids = new Set([
    ...steps.map(({ id }) => id),
    ...workers.flatMap(({ name }) => name ?? []),
  ]);
  return [...ids].filter(
    (id) => !described.has(id) && cataloguePage(id) !== undefined
  );
});

// Such a row registers nothing here, so the page's first look at it starts its download, once
// while Connect runs. After that the schedule tries again.
const asked = new Set<string>();
const fetchRowIcon = (id: string) =>
  Effect.suspend(() => {
    if (asked.has(id)) {
      return Effect.void;
    }
    asked.add(id);
    return refresh(id).pipe(
      withLogger("connect.site-icon"),
      Effect.forkDetach,
      Effect.asVoid
    );
  });

export const listSiteIconsLive = implement(listSiteIcons, () =>
  Effect.gen(function* list() {
    const found: { service: string; png_base64: string }[] = [];
    const known = yield* services.list;
    for (const service of known) {
      const site = yield* uncovered(service);
      if (!site || (yield* heldBack(service.id))) {
        continue;
      }
      const saved = yield* icons.get(service.id);
      if (
        Option.isSome(saved) &&
        saved.value.page === site.href &&
        (yield* matches(service.id, site.href, saved.value.registration))
      ) {
        found.push({ service: service.id, png_base64: saved.value.png_base64 });
      }
    }
    const described = new Set(known.map(({ id }) => id));
    for (const id of yield* rowsWithout(described)) {
      const saved = Option.getOrUndefined(yield* icons.get(id));
      if (
        saved?.registration === CATALOGUE &&
        saved.page === cataloguePage(id)?.href
      ) {
        found.push({ service: id, png_base64: saved.png_base64 });
      } else {
        yield* fetchRowIcon(id);
      }
    }
    (yield* EvlogLogger).set({ site_icons: found.length });
    return { icons: found };
  })
);

// The adapter observes a fixed daily tick. Count UTC days from a Sunday so a changed
// interval takes effect without restarting Connect or replacing the observer.
const SUNDAY = Date.UTC(1970, 0, 4);
export const refreshOn = (scheduled: Date) =>
  Effect.gen(function* refreshDue() {
    const days = Math.floor((scheduled.getTime() - SUNDAY) / 86_400_000);
    if (days % (yield* settings.get).site_icon_every_days !== 0) {
      return;
    }
    // evlog merges nested fields. Collect each download separately so a refusal
    // cannot become part of the next service's result on the same cron tick.
    const outcomes: unknown[] = [];
    const described = yield* services.list;
    const ids = described.map(({ id }) => id);
    for (const id of [...ids, ...(yield* rowsWithout(new Set(ids)))]) {
      if (!(yield* heldBack(id))) {
        const log = createLogger();
        yield* refresh(id).pipe(Effect.provideService(EvlogLogger, log));
        const outcome = log.getContext().site_icon;
        if (outcome !== undefined) {
          outcomes.push(outcome);
        }
      }
    }
    (yield* EvlogLogger).set({ site_icons: outcomes });
  });

export const iconSchedule = schedule(
  {
    cron: "17 3 * * *",
    description:
      "Refreshes missing and saved site icons on the configured days.",
    id: `${manifest.name}::site-icons::refresh`,
  },
  ({ scheduled }) => refreshOn(scheduled)
);
