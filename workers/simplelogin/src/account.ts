// The handlers for the account, its mailboxes, domains, settings and notifications.
import { given, ServiceRefused, UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  createMailbox,
  deleteMailbox,
  domainTrash,
  getAccount,
  getSettings,
  listDomains,
  listMailboxes,
  listNotifications,
  readNotification,
  updateDomain,
  updateMailbox,
  updateSettings,
} from "./contracts.ts";
import { domains, mailboxes, options } from "./requests.ts";
import { note, service } from "./service.ts";
import {
  Domain,
  Mailbox,
  Notification,
  RandomDomain,
  Settings,
  Stats,
  Trash,
  UserInfo,
} from "./shapes.ts";

export const getAccountLive = implement(getAccount, ({ account }) =>
  Effect.all(
    {
      offer: options(account),
      stats: service
        .send({ account, method: "GET", path: "/api/stats" })
        .pipe(service.as(Stats)),
      user: service
        .send({ account, method: "GET", path: "/api/user_info" })
        .pipe(service.as(UserInfo)),
    },
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map(({ offer, stats, user }) => ({
      ...user,
      can_create_alias: offer.can_create,
      stats,
    })),
    Effect.tap((found) => note({ premium: found.is_premium }))
  )
);

export const listMailboxesLive = implement(listMailboxes, ({ account }) =>
  mailboxes(account).pipe(
    Effect.tap((found) => note({ mailboxes: found.mailboxes.length }))
  )
);

export const createMailboxLive = implement(
  createMailbox,
  ({ account, email }) =>
    service
      .send({
        account,
        body: { email },
        method: "POST",
        path: "/api/mailboxes",
      })
      .pipe(
        service.as(Mailbox),
        Effect.tap((made) => note({ mailbox: made.id }))
      )
);

// SimpleLogin answers a change with { updated: true }; the mailbox is read back after it.
export const updateMailboxLive = implement(
  updateMailbox,
  ({ account, id, ...fields }) =>
    Effect.gen(function* update() {
      yield* service.send({
        account,
        body: given(fields),
        method: "PUT",
        path: `/api/mailboxes/${id}`,
      });
      const { mailboxes: all } = yield* mailboxes(account);
      const changed = all.find((one) => one.id === id);
      if (changed === undefined) {
        return yield* new UnexpectedAnswer({
          reason: `mailbox ${id} was changed but is no longer listed`,
          service: service.service.name,
        });
      }
      yield* note({ mailbox: id });
      return changed;
    })
);

export const deleteMailboxLive = implement(
  deleteMailbox,
  ({ account, id, transfer_aliases_to }) =>
    service
      .send({
        account,
        // -1 tells SimpleLogin to delete the aliases with the mailbox.
        body: { transfer_aliases_to: transfer_aliases_to ?? -1 },
        method: "DELETE",
        path: `/api/mailboxes/${id}`,
      })
      .pipe(Effect.as({ id }))
);

export const listDomainsLive = implement(listDomains, ({ account }) =>
  domains(account).pipe(
    Effect.map((found) => ({ domains: found })),
    Effect.tap((found) => note({ domains: found.domains.length }))
  )
);

// SimpleLogin refuses an empty change; with nothing to change the domain is only read.
export const updateDomainLive = implement(
  updateDomain,
  ({ account, id, ...fields }) => {
    const changes = given(fields);
    return Object.keys(changes).length === 0
      ? domains(account).pipe(
          Effect.flatMap((all) => {
            const found = all.find((one) => one.id === id);
            return found === undefined
              ? Effect.fail(
                  new ServiceRefused({
                    reason: "Forbidden",
                    service: service.service.name,
                    status: 403,
                  })
                )
              : Effect.succeed(found);
          })
        )
      : service
          .send({
            account,
            body: changes,
            method: "PATCH",
            path: `/api/custom_domains/${id}`,
          })
          .pipe(
            service.as(Schema.Struct({ custom_domain: Domain })),
            Effect.map(({ custom_domain }) => custom_domain)
          );
  }
);

export const domainTrashLive = implement(domainTrash, ({ account, id }) =>
  service
    .send({ account, method: "GET", path: `/api/custom_domains/${id}/trash` })
    .pipe(service.as(Trash))
);

export const getSettingsLive = implement(getSettings, ({ account }) =>
  Effect.all(
    {
      random_alias_domains: service
        .send({ account, method: "GET", path: "/api/v2/setting/domains" })
        .pipe(service.as(Schema.Array(RandomDomain))),
      settings: service
        .send({ account, method: "GET", path: "/api/setting" })
        .pipe(service.as(Settings)),
    },
    { concurrency: "unbounded" }
  )
);

export const updateSettingsLive = implement(
  updateSettings,
  ({ account, ...fields }) =>
    service
      .send({
        account,
        body: given(fields),
        method: "PATCH",
        path: "/api/setting",
      })
      .pipe(service.as(Settings))
);

export const listNotificationsLive = implement(
  listNotifications,
  ({ account, page = 0 }) =>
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
        ),
        Effect.map(({ more, notifications }) => ({
          next_page: more ? page + 1 : null,
          notifications,
        }))
      )
);

// The docs give POST /api/notifications/:id; SimpleLogin's code serves it under /read.
export const readNotificationLive = implement(
  readNotification,
  ({ account, id }) =>
    service
      .send({ account, method: "POST", path: `/api/notifications/${id}/read` })
      .pipe(Effect.as({ id }))
);
