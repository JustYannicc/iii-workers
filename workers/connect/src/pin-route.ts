// The start page's part in a sign-in by code: starting it, then the page that shows the service's
// code and link and updates by itself until the sign-in is saved or given up.
import { Clock, Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { publicAccount, signInUrl } from "./accounts.ts";
import type { PinService } from "./contracts.ts";
import * as pages from "./pages.ts";
import type { PageResponse } from "./pages.ts";
import { PinSignIns } from "./pin-sign-in.ts";
import type { PinState } from "./pin-sign-in.ts";

/** Seconds between the waiting page's own reloads. */
const RELOAD_SECONDS = 3;

/** The page while the service waits for the person: the service, where to go, and the code. */
const waitingPage = (
  base: string,
  state: Extract<PinState, { readonly _tag: "Waiting" }>
): PageResponse =>
  pages.page(
    200,
    `Sign in to ${state.name}`,
    `<h1>Sign in to ${pages.escape(state.name)}</h1><p>For ${pages.escape(state.service)}: open <code>${pages.escape(state.address)}</code>, sign in there and allow this connection. If it asks for a code, it is:</p><p class="code"><code>${pages.escape(state.code)}</code></p><p class="actions"><a class="button" href="${pages.escape(state.link)}" target="_blank" rel="noopener noreferrer">Open ${pages.escape(state.address)}</a><a class="button again" href="${pages.escape(base)}/connect">Cancel</a></p><p class="muted">This page updates by itself once ${pages.escape(state.name)} says yes.</p>`,
    { refresh: String(RELOAD_SECONDS) }
  );

const stateOf = Effect.fnUntraced(function* stateOf(
  base: string,
  service: PinService,
  account: string,
  id: string
) {
  const again = {
    href: signInUrl(base, service.id, account),
    label: "Try again",
  };
  const state = yield* (yield* PinSignIns).state(id);
  if (state === undefined) {
    return pages.failedPage(
      base,
      410,
      "This sign-in is over or was never started here. Start it again.",
      again
    );
  }
  if (state._tag === "Waiting") {
    return waitingPage(base, state);
  }
  if (state._tag === "Failed") {
    return pages.failedPage(base, 400, state.reason, again);
  }
  // A sign-in by code is not renewed: the page says to sign in again when it stops working.
  return pages.connectedPage(
    base,
    state.name,
    yield* publicAccount(state.record),
    [],
    false
  );
});

/** How long the token a confirm page carries may be used. */
const CONFIRM_MS = 10 * 60 * 1000;
/** Tokens offered and not yet used, at most this many. */
const MOST_OFFERED = 50;
const offered = new Map<string, number>();

/** A token for one confirm page: whoever has the page may continue, once. */
const offer = (moment: number) => {
  for (const [token, until] of offered) {
    if (until <= moment || offered.size >= MOST_OFFERED) {
      offered.delete(token);
    }
  }
  const token = crypto.randomUUID();
  offered.set(token, moment + CONFIRM_MS);
  return token;
};

/** Whether `token` was offered and is still good; it is spent either way. */
const redeem = (token: string | undefined, moment: number) => {
  if (token === undefined) {
    return false;
  }
  const until = offered.get(token);
  offered.delete(token);
  return until !== undefined && until > moment;
};

/** Start a sign-in by code from connect's own page, or show the one a `pin` id names. */
export const startPinSignIn = Effect.fnUntraced(function* startPinSignIn(
  base: string,
  service: PinService,
  account: string,
  query: Readonly<Record<string, string>>,
  fromThisPage: boolean
) {
  const log = yield* EvlogLogger;
  if (query.pin !== undefined) {
    return yield* stateOf(base, service, account, query.pin);
  }
  // A code is asked for only from connect's own page: a link from anywhere else is shown first,
  // so a page elsewhere cannot start sign-ins that poll the service. A browser that does not say
  // where a request comes from continues with the one-use token the page it was shown carries.
  const moment = yield* Clock.currentTimeMillis;
  if (!fromThisPage && !redeem(query.confirm, moment)) {
    const where = new URL(service.auth.link.replaceAll(/\{\w+\}/gu, "x"))
      .origin;
    const { confirm: _old, ...rest } = query;
    return pages.confirmPage(base, service.name, where, {
      ...rest,
      confirm: offer(moment),
    });
  }
  return yield* (yield* PinSignIns).begin(service, account).pipe(
    Effect.map((id) => {
      const url = new URL(signInUrl(base, service.id, account));
      url.searchParams.set("pin", id);
      return pages.redirect(url.href);
    }),
    Effect.catch((error) =>
      Effect.sync(() => {
        log.set({ connect: { refused: error.kind } });
        return pages.failedPage(base, 502, error.reason, {
          href: signInUrl(base, service.id, account),
          label: "Try again",
        });
      })
    )
  );
});
