// The start page's part in an Amazon device sign-in: starting it, then the page that shows the
// code and Amazon's page to enter it at, and updates by itself until the device is registered or
// the sign-in is given up. Nothing is typed here: the code is entered at Amazon.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { asCalled, namedIn, publicAccount, signInUrl } from "./accounts.ts";
import { AmazonSignIns, codeLink } from "./amazon-sign-in.ts";
import type { AmazonState } from "./amazon-sign-in.ts";
import { followStart } from "./attempts.ts";
import { amazonDomain } from "./contracts.ts";
import type { AmazonService } from "./contracts.ts";
import * as pages from "./pages.ts";
import type { PageResponse } from "./pages.ts";
import { backOr } from "./way-back.ts";

/** Seconds between the waiting page's own reloads. */
const RELOAD_SECONDS = 3;

/** The page while Amazon waits for the person: the code, large, and Amazon's page to enter it at. */
export const waitingPage = (
  state: Extract<AmazonState, { readonly _tag: "Waiting" }>
): PageResponse =>
  pages.page(
    200,
    `Sign in with Amazon for ${state.name}`,
    `<h1>Sign in with Amazon</h1><p>Open Amazon's page, sign in there, and enter this code to let ${pages.escape(state.name)} use your account:</p><p class="code"><code>${pages.escape(state.code)}</code></p><p class="actions"><a class="button" href="${pages.escape(state.link)}" target="_blank" rel="noopener noreferrer">Open Amazon's page</a></p><p class="muted">Waiting for Amazon. This page updates by itself once the code is entered. To stop, close this tab.</p>`,
    { refresh: String(RELOAD_SECONDS) }
  );

const stateOf = Effect.fnUntraced(function* stateOf(
  base: string,
  service: AmazonService,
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
    label: "Sign in again",
  };
  const state = yield* (yield* AmazonSignIns).state(id);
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

/** Start an Amazon device sign-in, or show the one an `amazon` id names. */
export const startAmazonSignIn = Effect.fnUntraced(function* startAmazonSignIn(
  base: string,
  service: AmazonService,
  account: string,
  query: Readonly<Record<string, string>>,
  fromThisPage: boolean
) {
  const log = yield* EvlogLogger;
  // Whether the person gave the name: carried through the code page and every retry link.
  const named = namedIn(query, account);
  // A renewal stays one through every page of this sign-in.
  const renew = query.again === "1";
  if (query.amazon !== undefined) {
    return yield* stateOf(base, service, account, query.amazon, named, renew);
  }
  // A device is asked for only from connect's own page: a link from anywhere else is shown first,
  // so a page elsewhere cannot start sign-ins that ask Amazon for codes.
  if (!fromThisPage) {
    const where = new URL(codeLink(amazonDomain(service))).origin;
    return pages.confirmPage(base, service.name, where, query);
  }
  return yield* followStart(
    (yield* AmazonSignIns).begin(service, account, named, renew),
    query,
    service.id,
    account,
    (id) => id
  ).pipe(
    Effect.map((id) => {
      const url = new URL(
        signInUrl(base, service.id, account, undefined, named, renew)
      );
      url.searchParams.set("amazon", id);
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
