// The reads more than one place makes: alias options, a page of aliases, one alias, an alias's
// activity and contacts, the notifications, the mailboxes, the custom domains.
import { Effect, Schema } from "effect";

import { service } from "./service.ts";
import {
  Activity,
  Alias,
  Contact,
  Domain,
  Mailbox,
  Notification,
  Suffix,
} from "./shapes.ts";
import type { AliasFilter } from "./shapes.ts";

export type Account = string | undefined;

// What alias options answers; signed_suffix is what a custom alias is made with.
const Options = Schema.Struct({
  can_create: Schema.Boolean,
  prefix_suggestion: Schema.String,
  recommendation: Schema.optionalKey(
    Schema.Struct({ alias: Schema.String, hostname: Schema.String })
  ),
  suffixes: Schema.Array(
    Schema.Struct({ ...Suffix.fields, signed_suffix: Schema.String })
  ),
});

/** Alias options, for a host name when given. */
export const options = (account: Account, hostname?: string) =>
  service
    .send({
      account,
      method: "GET",
      path: "/api/v5/alias/options",
      query: { hostname },
    })
    .pipe(service.as(Options));

/** One page of aliases: all, or one kind, or those matching a search. */
export const aliasesPage = (
  account: Account,
  {
    only,
    page = 0,
    query,
  }: {
    readonly only?: AliasFilter | undefined;
    readonly page?: number | undefined;
    readonly query?: string | undefined;
  }
) =>
  service
    .send({
      account,
      // A search goes in the body, which SimpleLogin takes on POST as well as GET.
      ...(query === undefined
        ? { method: "GET" as const }
        : { body: { query }, method: "POST" as const }),
      path: "/api/v2/aliases",
      query: { page_id: page, ...(only === undefined ? {} : { [only]: true }) },
    })
    .pipe(service.as(Schema.Struct({ aliases: Schema.Array(Alias) })));

export const aliasPath = (id: number) => `/api/aliases/${id}`;

/** One page of an alias's activity, newest first. */
export const activitiesPage = (account: Account, id: number, page: number) =>
  service
    .send({
      account,
      method: "GET",
      path: `${aliasPath(id)}/activities`,
      query: { page_id: page },
    })
    .pipe(
      service.as(Schema.Struct({ activities: Schema.Array(Activity) })),
      Effect.map(({ activities }) => activities)
    );

/** One page of an alias's contacts, newest first. */
export const contactsPage = (account: Account, aliasId: number, page: number) =>
  service
    .send({
      account,
      method: "GET",
      path: `${aliasPath(aliasId)}/contacts`,
      query: { page_id: page },
    })
    .pipe(
      service.as(Schema.Struct({ contacts: Schema.Array(Contact) })),
      Effect.map(({ contacts }) => contacts)
    );

/** One page of notifications, unread first, newest first; `more` when another follows. */
export const notificationsPage = (account: Account, page: number) =>
  service
    .send({
      account,
      method: "GET",
      path: "/api/notifications",
      query: { page },
    })
    .pipe(
      service.as(
        Schema.Struct({
          more: Schema.Boolean,
          notifications: Schema.Array(Notification),
        })
      )
    );

export const readAlias = (account: Account, id: number) =>
  service
    .send({ account, method: "GET", path: aliasPath(id) })
    .pipe(service.as(Alias));

export const mailboxes = (account: Account) =>
  service
    .send({ account, method: "GET", path: "/api/v2/mailboxes" })
    .pipe(service.as(Schema.Struct({ mailboxes: Schema.Array(Mailbox) })));

// The docs show a bare list; SimpleLogin's code answers { custom_domains: [...] }. Both are read.
const Domains = Schema.Union([
  Schema.Struct({ custom_domains: Schema.Array(Domain) }),
  Schema.Array(Domain),
]);

export const domains = (account: Account) =>
  service.send({ account, method: "GET", path: "/api/custom_domains" }).pipe(
    service.as(Domains),
    Effect.map((found) =>
      "custom_domains" in found ? found.custom_domains : found
    )
  );
