// The pages, served through iii's http worker: the list, the start of a sign-in, the address the
// service sends the browser back to, and the link of a key.
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountsOf,
  confirmationOf,
  findService,
  movedSince,
  onOf,
  publicAccount,
  publicAccounts,
  publicUrl,
  services,
  signInUrl,
  suiteName,
  suiteOf,
  suitesOf,
  takesOf,
} from "./accounts.ts";
import type { AccountRecord, Move } from "./accounts.ts";
import {
  AccountLabel,
  callbackPage,
  homePage,
  isOAuth,
  linkPage,
  SecretReference,
  startPage,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { link } from "./keys.ts";
import { operatorSet } from "./oauth.ts";
import * as pages from "./pages.ts";
import { liveServices } from "./service-owners.ts";
import { settings } from "./settings.ts";
import { SignIns } from "./sign-in.ts";
import { atSite, isSite } from "./sites.ts";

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
    const known = yield* liveServices(yield* services.list);
    const records = yield* publicAccounts();
    const suites = yield* Effect.forEach(
      suitesOf(known),
      Effect.fnUntraced(function* suiteView({ members, name, suite }) {
        const [first] = members;
        const needsSetUp =
          first !== undefined &&
          isOAuth(first) &&
          first.auth.client.type === "operator" &&
          !(yield* operatorSet(first));
        return {
          accounts: records.filter((record) => record.service === suite),
          id: suite,
          name,
          needsSetUp,
          services: members.map(({ id, name: called, opt_in: optIn }) => ({
            id,
            name: called,
            ...(optIn === true ? { optIn } : {}),
          })),
          ...keyUserOf(first),
          ...(first?.site === undefined
            ? {}
            : { site: { example: first.site.example, name: first.site.name } }),
          takes: first === undefined ? ("sign_in" as const) : takesOf(first),
        };
      }),
      { concurrency: "unbounded" }
    );
    return pages.homePage(
      base,
      suites.toSorted((a, b) => a.name.localeCompare(b.name)),
      configured.trim() === ""
    );
  })
);

const isLabel = Schema.is(AccountLabel);

/** What the page calls the user a key goes with: an email for basic auth, a client id for a client. */
const keyUserOf = (
  service: Service | undefined
): { readonly keyUser?: string } => {
  if (service?.auth.type === "client_credentials") {
    return { keyUser: "The client's id" };
  }
  return service?.auth.type === "api_key" && service.auth.in === "basic"
    ? { keyUser: "The user it goes with, such as your email" }
    : {};
};

/** The site a form gave, as a field of a call, or no field when it was left empty. */
const siteField = (value: string | undefined): { readonly site?: string } => {
  const site = filled(value);
  return site === undefined ? {} : { site };
};

/** The user a form gave for a basic-auth key, as a field of a call, or no field. */
const userField = (value: string | undefined): { readonly user?: string } => {
  const user = filled(value);
  return user === undefined ? {} : { user };
};

/** A form field as given, or nothing when it was left empty. */
const filled = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
};
const isReference = Schema.is(SecretReference);

// The services a sign-in form ticked: the http worker gives one value per name, so each is a
// name of its own, on.<service>.
const ticked = (query: Readonly<Record<string, string>>): string[] =>
  Object.keys(query)
    .filter((name) => name.startsWith("on."))
    .map((name) => name.slice(3));

/** Every move of these services, as registered now, since the account was connected. */
const movedAmong = Effect.fnUntraced(function* movedAmong(
  ids: readonly string[],
  record: AccountRecord
) {
  const moves: Move[] = [];
  for (const id of new Set(ids)) {
    const found = yield* services.get(id);
    if (Option.isSome(found)) {
      moves.push(...movedSince(found.value, record));
    }
  }
  return moves;
});

export const startPageLive = implement(
  startPage,
  ({ headers, query_params: query }) =>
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
      // Services to turn on come from this page's own form only, never from a link.
      const fromThisPage = headers["sec-fetch-site"] === "same-origin";
      const turnOn = fromThisPage ? ticked(query) : [];
      // A service that moved since this account was connected is shown before the sign-in goes
      // there, for every service the sign-in asks for again: the person confirms every new address
      // at once on this page, whose form carries them back as confirm.
      const existing = (yield* accountsOf(suiteOf(service))).find(
        (record) => record.account === account
      );
      const moves =
        existing === undefined
          ? []
          : yield* movedAmong(
              [service.id, ...Object.keys(onOf(existing)), ...turnOn],
              existing
            );
      const confirmation = confirmationOf(moves);
      if (
        moves.length > 0 &&
        !(fromThisPage && query.confirm === confirmation)
      ) {
        log.set({ connect: { moved: moves } });
        return pages.movedPage(base, moves, confirmation, query, turnOn);
      }
      // An address named by a link, not typed on this page, is shown before anyone goes there.
      const site = filled(query.site)?.toLowerCase();
      if (
        site !== undefined &&
        headers["sec-fetch-site"] !== "same-origin" &&
        isSite(service, site)
      ) {
        const at = atSite(service, site);
        const address = new URL(
          at.auth.type === "oauth2" ? at.auth.issuer : at.api.base_url
        ).origin;
        return pages.confirmPage(base, suiteName(service), address, query);
      }
      return yield* (yield* SignIns).begin(service, account, turnOn, site).pipe(
        Effect.map(pages.redirect),
        Effect.catch((error) =>
          Effect.sync(() => {
            log.set({ connect: { refused: error.kind } });
            return pages.failedPage(base, 502, error.reason, {
              href: signInUrl(base, service.id, account, site),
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
    const { record, service, withheld } = finished.success;
    log.set({ connect: { account: record.account, service: service.id } });
    return pages.connectedPage(
      base,
      suiteName(service),
      yield* publicAccount(record),
      withheld
    );
  })
);

// Linking writes an account, so only this page's own form may ask for it, never another site.
// A pasted or forged link reads as none or as another site, and a client that is not a browser
// sends nothing: only this page's own form is let through.
const fromThisSite = (headers: Readonly<Record<string, string>>) =>
  headers["sec-fetch-site"] === "same-origin";

export const linkPageLive = implement(
  linkPage,
  ({ headers, query_params: query }) =>
    Effect.gen(function* linkPageHandler() {
      const log = yield* EvlogLogger;
      const base = yield* publicUrl;
      if (!fromThisSite(headers)) {
        return pages.failedPage(
          base,
          403,
          "Link a key from the accounts page itself."
        );
      }
      const account = pages.tidyName(query.account ?? "");
      const secret = (query.secret ?? "").trim();
      if (!isLabel(account) || !isReference(secret)) {
        return pages.failedPage(
          base,
          400,
          "Give the account a short name made of letters and digits, and say where the key is kept, such as secret://TODOIST_KEY."
        );
      }
      const found = yield* findService(query.service ?? "").pipe(Effect.option);
      if (Option.isNone(found)) {
        return pages.failedPage(
          base,
          404,
          "That service is not available here right now."
        );
      }
      const service = found.value;
      log.set({ connect: { account, service: service.id } });
      return yield* link({
        account,
        secret,
        service: service.id,
        ...siteField(query.site),
        ...userField(query.user),
      }).pipe(
        Effect.map((linked) =>
          pages.connectedPage(base, suiteName(service), linked)
        ),
        Effect.catchTags({
          SignInFailed: (failure) =>
            Effect.sync(() => {
              log.set({ connect: { refused: failure.kind } });
              return pages.failedPage(base, 400, failure.reason);
            }),
          UnknownService: () =>
            Effect.succeed(
              pages.failedPage(
                base,
                404,
                "That service is not available here right now."
              )
            ),
        })
      );
    })
);
