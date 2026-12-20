// A small, per-service record alongside the description. A failed lookup never replaces it.
import { Effect, Option } from "effect";
import { withLogger } from "evlog/effect";
import { EvlogLogger, implement, raise } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { logoOf } from "service-logos";

import manifest from "../package.json" with { type: "json" };
import { services } from "./accounts.ts";
import { listSiteIcons, siteIconsChanged } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { declaredFor, heldBack } from "./declared-entries.ts";
import { registering } from "./registering.ts";
import { settings } from "./settings.ts";
import { icons, refreshOnce } from "./site-icon-records.ts";
import { findIcon, vendorPage } from "./site-icons.ts";

const uncovered = Effect.fnUntraced(function* uncovered(service: Service) {
  if (
    logoOf(service.id).kind === "icon" ||
    (yield* declaredFor(service.id))?.entry.logo !== undefined
  ) {
    return;
  }
  return vendorPage(service);
});

export const siteIconsChangedLive = implement(siteIconsChanged, () =>
  Effect.succeed({})
);

// Compare and write under the same lock as registration, removal and suite replacement.
// All web, resize and notification calls stay outside it.
const save = (id: string, page: string, png: string, current: () => boolean) =>
  Effect.gen(function* saveIfCurrent() {
    const registered = yield* services.get(id);
    if (
      !current() ||
      Option.isNone(registered) ||
      vendorPage(registered.value)?.href !== page
    ) {
      return false;
    }
    yield* icons.set(id, { page, png_base64: png });
    return true;
  }).pipe(registering);

const refresh = (service: Service) =>
  Effect.gen(function* refreshService() {
    const site = yield* uncovered(service);
    if (!site) {
      return;
    }
    yield* refreshOnce(service.id, site.href, (current) =>
      Effect.gen(function* download() {
        // Reserve the slot immediately, but let registration return before any I/O.
        yield* Effect.yieldNow;
        const log = yield* EvlogLogger;
        log.set({ site_icon: { service: service.id } });
        const png = yield* findIcon(site, yield* settings.get);
        const saved =
          png !== null && (yield* save(service.id, site.href, png, current));
        log.set({ site_icon: { saved } });
        if (saved) {
          yield* raise(siteIconsChanged, {}).pipe(
            Effect.catch(() =>
              Effect.logWarning("Could not announce a saved site icon")
            )
          );
        }
      })
    );
  }).pipe(
    Effect.catchCause(() => Effect.logWarning("Could not refresh a site icon"))
  );

// This cache fill outlives the registration call. The next registration or cron can retry it.
export const fetchRegisteredIcon = (service: Service) =>
  refresh(service).pipe(
    withLogger("connect.site-icon"),
    Effect.forkDetach({ startImmediately: true })
  );

export const listSiteIconsLive = implement(listSiteIcons, () =>
  Effect.gen(function* list() {
    const found: { service: string; png_base64: string }[] = [];
    for (const service of yield* services.list) {
      const site = yield* uncovered(service);
      if (!site || (yield* heldBack(service.id))) {
        continue;
      }
      const saved = yield* icons.get(service.id);
      if (Option.isSome(saved) && saved.value.page === site.href) {
        found.push({ service: service.id, png_base64: saved.value.png_base64 });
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
    for (const service of yield* services.list) {
      if (!(yield* heldBack(service.id))) {
        // Earlier downloads can take time. Do not queue a page since removed or replaced.
        const current = yield* services.get(service.id);
        if (Option.isSome(current)) {
          yield* refresh(current.value);
        }
      }
    }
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
