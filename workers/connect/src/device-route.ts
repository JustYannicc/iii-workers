// The start page's part in an Identity Center sign-in: starting it from the form, then the page
// that shows AWS's link and code and updates by itself until the sign-in is saved or given up.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { asCalled, namedIn, publicAccount, signInUrl } from "./accounts.ts";
import { followStart } from "./attempts.ts";
import type { CenterService } from "./contracts.ts";
import { DeviceSignIns } from "./device-sign-in.ts";
import type { DeviceState } from "./device-sign-in.ts";
import { portalOf } from "./identity-center-portal.ts";
import * as pages from "./pages.ts";
import type { PageResponse } from "./pages.ts";
import { ownPlace } from "./place.ts";
import { isSite } from "./sites.ts";
import { backOr } from "./way-back.ts";

/** Seconds between the waiting page's own reloads. */
const RELOAD_SECONDS = 5;

const filled = (value: string | undefined) => {
  const trimmed = value?.trim().toLowerCase();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};

/** The page while AWS waits for the person: AWS's link, the code to check there, and a reload. */
export const waitingPage = (
  state: Extract<DeviceState, { readonly _tag: "Waiting" }>
): PageResponse =>
  pages.page(
    200,
    `Approve ${state.name} at AWS`,
    `<h1>Approve the sign-in at AWS</h1><p>Open AWS's page, check that it shows the code <code>${pages.escape(state.code)}</code>, and sign in the way your organization does.</p><p class="actions"><a class="button" href="${pages.escape(state.link)}" target="_blank" rel="noopener noreferrer">Open AWS's page</a></p><p class="muted">This page updates by itself once AWS says yes. To stop, close this tab.</p>`,
    { refresh: String(RELOAD_SECONDS) }
  );

const stateOf = Effect.fnUntraced(function* stateOf(
  base: string,
  service: CenterService,
  account: string,
  id: string,
  /** Whether the sign-in's name was given: its retry link says so too. */
  named: boolean,
  /** Whether it renews the account: its retry link stays a renewal. */
  renew?: boolean
) {
  const again = {
    href: signInUrl(
      base,
      service.id,
      account,
      undefined,
      named,
      renew === true
    ),
    label: "Try again",
  };
  const state = yield* (yield* DeviceSignIns).state(id);
  if (state === undefined) {
    return yield* backOr(
      id,
      pages.failedPage(
        410,
        "This sign-in is over or was never started here. Start it again.",
        again
      )
    );
  }
  if (state._tag === "Waiting") {
    return waitingPage(state);
  }
  if (state._tag === "Failed") {
    return yield* backOr(id, pages.failedPage(400, state.reason, again));
  }
  return yield* backOr(
    id,
    pages.connectedPage(
      state.name,
      yield* asCalled(yield* publicAccount(state.record))
    )
  );
});

/**
 * Start an Identity Center sign-in from the form, or show the one a `device` id names. A portal
 * named by a link, not typed on this page, is shown before anything goes to AWS.
 */
export const startDeviceSignIn = Effect.fnUntraced(function* startDeviceSignIn(
  base: string,
  service: CenterService,
  account: string,
  query: Readonly<Record<string, string>>,
  fromThisPage: boolean
) {
  const log = yield* EvlogLogger;
  // Whether the person gave the name: carried through the code page and every retry link.
  const named = namedIn(query, account);
  // A renewal stays one through every page of this sign-in.
  const renew = query.again === "1";
  if (query.device !== undefined) {
    return yield* stateOf(base, service, account, query.device, named, renew);
  }
  const site = filled(query.site);
  // Only from this page's own form; a link, with or without an address, is shown first: the
  // portal by its host, also when the link carries its start URL.
  if (!fromThisPage) {
    const host =
      site === undefined ? undefined : (portalOf(site)?.host ?? site);
    const where =
      host !== undefined && isSite(service, host, yield* ownPlace)
        ? `https://${host}`
        : "AWS";
    return pages.confirmPage(base, service.name, where, query);
  }
  return yield* followStart(
    (yield* DeviceSignIns).begin(
      service,
      account,
      site,
      filled(query.region),
      namedIn(query, account),
      renew
    ),
    query,
    service.id,
    account,
    (id) => id
  ).pipe(
    Effect.map((id) => {
      const url = new URL(
        signInUrl(base, service.id, account, undefined, named, renew)
      );
      url.searchParams.set("device", id);
      return pages.redirect(url.href);
    }),
    Effect.catch((error) =>
      Effect.sync(() => {
        log.set({ connect: { refused: error.kind } });
        // Only Connections has fields for correcting the portal and region.
        if (error.kind === "site") {
          return pages.failedPage(502, error.reason);
        }
        return pages.failedPage(502, error.reason, {
          href: signInUrl(base, service.id, account, site, named, renew),
          label: "Try again",
        });
      })
    )
  );
});
