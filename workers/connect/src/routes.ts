// The three pages, served through iii's http worker: the list, the start of a sign-in, and the
// address the service sends the browser back to.
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  findService,
  publicAccount,
  publicAccounts,
  publicUrl,
  services,
  signInUrl,
} from "./accounts.ts";
import {
  AccountLabel,
  callbackPage,
  homePage,
  startPage,
} from "./contracts.ts";
import * as pages from "./pages.ts";
import { settings } from "./settings.ts";
import { SignIns } from "./sign-in.ts";

// A script on another site asking for this page would be handed every account's name. A person
// following a link is a navigation; anything else from another site is refused.
const fromAnotherSite = (headers: Readonly<Record<string, string>>) =>
  headers["sec-fetch-site"] === "cross-site" &&
  headers["sec-fetch-mode"] !== "navigate";

export const homePageLive = implement(homePage, ({ headers }) =>
  Effect.gen(function* homePageHandler() {
    const base = yield* publicUrl;
    if (fromAnotherSite(headers)) {
      return pages.failedPage(base, 403, "Open this page directly.");
    }
    const { public_url: configured } = yield* settings.get;
    const known = yield* services.list;
    const records = yield* publicAccounts();
    return pages.homePage(
      base,
      known
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((service) => ({
          accounts: records.filter((record) => record.service === service.id),
          id: service.id,
          name: service.name,
        })),
      configured.trim() === ""
    );
  })
);

const isLabel = Schema.is(AccountLabel);

export const startPageLive = implement(startPage, ({ query_params: query }) =>
  Effect.gen(function* startPageHandler() {
    const log = yield* EvlogLogger;
    const base = yield* publicUrl;
    const found = yield* findService(query.service ?? "").pipe(Effect.option);
    if (Option.isNone(found)) {
      return pages.failedPage(
        base,
        404,
        "That service is not available here right now."
      );
    }
    const service = found.value;
    // Without a name there is nothing to sign in: the page asks for one.
    if (query.account === undefined) {
      return pages.redirect(signInUrl(base, service.id));
    }
    const account = pages.tidyName(query.account);
    log.set({ connect: { account, service: service.id } });
    if (!isLabel(account)) {
      return pages.failedPage(
        base,
        400,
        "That name cannot be used. Pick a short one made of letters and digits, such as work."
      );
    }
    return yield* (yield* SignIns).begin(service, account).pipe(
      Effect.map(pages.redirect),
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
  })
);

export const callbackPageLive = implement(callbackPage, ({ query_params }) =>
  Effect.gen(function* callbackPageHandler() {
    const log = yield* EvlogLogger;
    const base = yield* publicUrl;
    const finished = yield* (yield* SignIns)
      .finish(query_params)
      .pipe(Effect.result);
    if (finished._tag === "Failure") {
      // The reason is written for the person and may name them; the log gets the kind only.
      log.set({ connect: { refused: finished.failure.kind } });
      return pages.failedPage(base, 400, finished.failure.reason);
    }
    const { record, service } = finished.success;
    log.set({ connect: { account: record.account, service: service.id } });
    return pages.connectedPage(
      base,
      service.name,
      yield* publicAccount(record)
    );
  })
);
