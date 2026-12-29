// The handlers for aliases: each is one to three requests through connect, decoded
// with the function's schema.
import { given, ServiceRefused, UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  aliasActivity,
  aliasForSite,
  aliasOptions,
  createCustomAlias,
  createRandomAlias,
  deleteAlias,
  describeDeleteAlias,
  getAlias,
  listAliases,
  NotWhatWasApproved,
  setAliasEnabled,
  updateAlias,
} from "./contracts.ts";
import { aliasDeletion } from "./contracts/aliases.ts";
import {
  activitiesPage,
  aliasesPage,
  aliasAt as alias,
  mailboxes,
  options,
  readAlias,
} from "./requests.ts";
import type { Account } from "./requests.ts";
import { note, send, service } from "./service.ts";
import { Alias, hostOf, hostnameOf, nextPage } from "./shapes.ts";
import type { AliasGenerator } from "./shapes.ts";

const randomAlias = (
  account: Account,
  input: {
    readonly hostname?: string | undefined;
    readonly mode?: typeof AliasGenerator.Type | undefined;
    readonly note?: string | undefined;
  }
) =>
  send({
    account,
    body: given({ note: input.note }),
    method: "POST",
    path: "/api/alias/random/new",
    query: { hostname: input.hostname, mode: input.mode },
  }).pipe(service.as(Alias));

export const listAliasesLive = implement(
  listAliases,
  ({ account, only, page = 0, query }) =>
    Effect.gen(function* listing() {
      const found = yield* aliasesPage(account, { only, page, query });
      yield* note({
        aliases: found.aliases.length,
        searched: query !== undefined,
      });
      return {
        aliases: found.aliases,
        next_page: nextPage(page, found.aliases.length),
      };
    })
);

export const getAliasLive = implement(getAlias, ({ account, id }) =>
  readAlias(account, id)
);

export const aliasOptionsLive = implement(aliasOptions, ({ account, site }) =>
  options(account, hostOf(site)).pipe(
    Effect.map(
      ({ can_create, prefix_suggestion, recommendation, suffixes }) => ({
        can_create,
        existing: recommendation?.alias ?? null,
        prefix_suggestion,
        suffixes: suffixes.map(({ is_custom, is_premium, suffix }) => ({
          is_custom,
          is_premium,
          suffix,
        })),
      })
    )
  )
);

export const aliasActivityLive = implement(
  aliasActivity,
  ({ account, id, page = 0 }) =>
    activitiesPage(account, id, page).pipe(
      Effect.map((activities) => ({
        activities,
        next_page: nextPage(page, activities.length),
      }))
    )
);

// SimpleLogin remembers which alias was made for which host name and names it in alias
// options; the alias itself is then found by searching for its address. A suggested alias the
// person turned off is handed back as it is: whether to turn it on is theirs to say.
export const aliasForSiteLive = implement(
  aliasForSite,
  ({ account, mode, note: text, site }) =>
    Effect.gen(function* forSite() {
      const hostname = hostnameOf(site);
      const { recommendation } = yield* options(account, hostname);
      if (recommendation !== undefined) {
        const { aliases } = yield* aliasesPage(account, {
          query: recommendation.alias,
        });
        const existing = aliases.find(
          (found) => found.email === recommendation.alias
        );
        if (existing !== undefined) {
          yield* note({ alias: existing.id, created: false });
          return { alias: existing, created: false };
        }
      }
      // An alias SimpleLogin suggests but its search leaves out (one due to be deleted) can come
      // back from random/new as it is, when the account names one-click aliases after the site.
      const made = yield* randomAlias(account, { hostname, mode, note: text });
      const created = made.email !== recommendation?.alias;
      yield* note({ alias: made.id, created });
      return { alias: made, created };
    })
);

export const createRandomAliasLive = implement(
  createRandomAlias,
  ({ account, site, ...input }) =>
    randomAlias(account, { ...input, hostname: hostOf(site) }).pipe(
      Effect.tap((made) => note({ alias: made.id }))
    )
);

// A custom alias is made with the suffix's signature, which alias options hands out and which
// expires; it is fetched for each call.
export const createCustomAliasLive = implement(
  createCustomAlias,
  ({ account, mailbox_ids, name, note: text, prefix, site, suffix }) =>
    Effect.gen(function* custom() {
      const hostname = hostOf(site);
      // The suffix's signature and, unless given, the default mailbox, fetched side by side.
      const { mailbox_ids: forwardTo, offered } = yield* Effect.all(
        {
          mailbox_ids:
            mailbox_ids === undefined
              ? mailboxes(account).pipe(
                  Effect.map(({ mailboxes: all }) =>
                    all.filter((one) => one.default).map((one) => one.id)
                  )
                )
              : Effect.succeed(mailbox_ids),
          offered: options(account, hostname),
        },
        { concurrency: "unbounded" }
      );
      const chosen = offered.suffixes.find((one) => one.suffix === suffix);
      // SimpleLogin would refuse it the same way; nothing is sent.
      if (chosen === undefined) {
        return yield* new ServiceRefused({
          // The account's suffixes name its own domains, and a reason lands on the wide event.
          reason:
            "the suffix is not one of this account's; simplelogin::aliases::options lists them",
          service: service.service.name,
          status: 400,
        });
      }
      const made = yield* send({
        account,
        body: given({
          alias_prefix: prefix,
          mailbox_ids: forwardTo,
          name,
          note: text,
          signed_suffix: chosen.signed_suffix,
        }),
        method: "POST",
        path: "/api/v3/alias/custom/new",
        query: { hostname },
      }).pipe(service.as(Alias));
      yield* note({ alias: made.id });
      return made;
    })
);

export const updateAliasLive = implement(
  updateAlias,
  ({ account, id, ...fields }) => {
    const changes = given(fields);
    // SimpleLogin refuses an empty change; with nothing to change the alias is only read.
    return Object.keys(changes).length === 0
      ? readAlias(account, id)
      : send({
          account,
          body: changes,
          method: "PATCH",
          ...alias(id),
        }).pipe(
          Effect.andThen(
            // By then the change is made: whatever the look ends in, the caller is told so.
            readAlias(account, id).pipe(
              Effect.mapError(
                () =>
                  new UnexpectedAnswer({
                    reason: `alias ${id} was changed, but it could not be read back; look with simplelogin::aliases::get before changing it again`,
                    service: service.service.name,
                  })
              )
            )
          )
        );
  }
);

// SimpleLogin only flips an alias; it is read first so the call says what to end up with.
export const setAliasEnabledLive = implement(
  setAliasEnabled,
  ({ account, enabled, id }) =>
    Effect.gen(function* setEnabled() {
      const current = yield* readAlias(account, id);
      if (current.enabled === enabled) {
        yield* note({ alias: id, changed: false });
        return { enabled, id };
      }
      const flipped = yield* send({
        account,
        method: "POST",
        ...alias(id, "/toggle"),
      }).pipe(service.as(Schema.Struct({ enabled: Schema.Boolean })));
      yield* note({ alias: id, changed: true });
      return { enabled: flipped.enabled, id };
    })
);

export const deleteAliasLive = implement(
  deleteAlias,
  ({ account, email_now, id }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteAlias);
      const { email } = yield* readAlias(account, id);
      if (email !== email_now) {
        return yield* new NotWhatWasApproved({ id, what: "alias" });
      }
      yield* send({ account, method: "DELETE", ...alias(id) });
      return { id };
    })
);

export const describeDeleteAliasLive = implementDescription(
  describeDeleteAlias,
  aliasDeletion.line
);
