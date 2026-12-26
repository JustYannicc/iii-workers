// The start page's part in a sign-in by code: starting it, then the page that shows the service's
// code and link and updates by itself until the sign-in is saved or given up.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { asCalled, namedIn, publicAccount, signInUrl } from "./accounts.ts";
import { followStart } from "./attempts.ts";
import type { PinService } from "./contracts.ts";
import * as pages from "./pages.ts";
import type { PageResponse } from "./pages.ts";
import { PinSignIns } from "./pin-sign-in.ts";
import type { PinState } from "./pin-sign-in.ts";
import { backOr } from "./way-back.ts";

/** Seconds between the waiting page's own reloads. */
const RELOAD_SECONDS = 3;

/** The page while the service waits for the person: the service, where to go, and the code. */
export const waitingPage = (
  state: Extract<PinState, { readonly _tag: "Waiting" }>
): PageResponse =>
  pages.page(
    200,
    `Sign in to ${state.name}`,
    `<h1>Sign in to ${pages.escape(state.name)}</h1><p>For ${pages.escape(state.service)}: open <code>${pages.escape(state.address)}</code>, sign in there and allow this connection. If it asks for a code, it is:</p><p class="code"><code>${pages.escape(state.code)}</code></p><p class="actions"><a class="button" href="${pages.escape(state.link)}" target="_blank" rel="noopener noreferrer">Open ${pages.escape(state.address)}</a></p><p class="muted">This page updates by itself once ${pages.escape(state.name)} says yes. To stop, close this tab.</p>`,
    { refresh: String(RELOAD_SECONDS) }
  );

const stateOf = Effect.fnUntraced(function* stateOf(
  base: string,
  service: PinService,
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
  const state = yield* (yield* PinSignIns).state(id);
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
  // A sign-in by code is not renewed: the page says to sign in again when it stops working.
  return yield* backOr(
    id,
    pages.connectedPage(
      state.name,
      yield* asCalled(yield* publicAccount(state.record)),
      [],
      false
    )
  );
});

/** Start a sign-in by code from connect's own page, or show the one a `pin` id names. */
export const startPinSignIn = Effect.fnUntraced(function* startPinSignIn(
  base: string,
  service: PinService,
  account: string,
  query: Readonly<Record<string, string>>,
  fromThisPage: boolean
) {
  const log = yield* EvlogLogger;
  // Whether the person gave the name: carried through the code page and every retry link.
  const named = namedIn(query, account);
  // A renewal stays one through every page of this sign-in.
  const renew = query.again === "1";
  if (query.pin !== undefined) {
    return yield* stateOf(base, service, account, query.pin, named, renew);
  }
  // A code is asked for only from connect's own page's form, posted from its own address: a link
  // from anywhere is shown first, so a page elsewhere cannot start sign-ins that poll the service.
  if (!fromThisPage) {
    const where = new URL(service.auth.link.replaceAll(/\{\w+\}/gu, "x"))
      .origin;
    return pages.confirmPage(base, service.name, where, query);
  }
  return yield* followStart(
    (yield* PinSignIns).begin(service, account, named, renew),
    query,
    service.id,
    account,
    (id) => id
  ).pipe(
    Effect.map((id) => {
      const url = new URL(
        signInUrl(base, service.id, account, undefined, named, renew)
      );
      url.searchParams.set("pin", id);
      return pages.redirect(url.href);
    }),
    Effect.catch((error) =>
      Effect.sync(() => {
        log.set({ connect: { refused: error.kind } });
        return pages.failedPage(502, error.reason, {
          href: signInUrl(base, service.id, account, undefined, named, renew),
          label: "Try again",
        });
      })
    )
  );
});
