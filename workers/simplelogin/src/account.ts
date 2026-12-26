// The handlers for the account, its mailboxes, domains, settings and notifications.
import { given, ServiceRefused, UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  createMailbox,
  deleteMailbox,
  describeCreateMailbox,
  describeDeleteMailbox,
  describeUpdateMailbox,
  domainTrash,
  getAccount,
  getSettings,
  listDomains,
  listMailboxes,
  listNotifications,
  NotWhatWasApproved,
  readNotification,
  updateDomain,
  updateMailbox,
  updateSettings,
} from "./contracts.ts";
import {
  mailboxChange,
  mailboxDeletion,
  newMailbox,
} from "./contracts/account.ts";
import { domains, mailboxes, notificationsPage, options } from "./requests.ts";
import { note, send, service } from "./service.ts";
import {
  Domain,
  Mailbox,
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
      stats: send({ account, method: "GET", path: "/api/stats" }).pipe(
        service.as(Stats)
      ),
      user: send({ account, method: "GET", path: "/api/user_info" }).pipe(
        service.as(UserInfo)
      ),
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

// Both mail the address given a link: only on the person's approval of exactly that call.
export const createMailboxLive = implement(
  createMailbox,
  ({ account, email }) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createMailbox);
      const made = yield* send({
        account,
        body: { email },
        method: "POST",
        path: "/api/mailboxes",
      }).pipe(service.as(Mailbox));
      yield* note({ mailbox: made.id });
      return made;
    })
);

export const describeCreateMailboxLive = implementDescription(
  describeCreateMailbox,
  newMailbox.line
);

export const describeUpdateMailboxLive = implementDescription(
  describeUpdateMailbox,
  mailboxChange.line
);

// SimpleLogin answers a change with { updated: true }; the mailbox is read back after it. By then the
// change is made: whatever the list ends in, the caller is told so, and not to make it again.
export const updateMailboxLive = implement(
  updateMailbox,
  ({ account, email_now, id, ...fields }) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateMailbox);
      const { mailboxes: before } = yield* mailboxes(account);
      if (before.find((one) => one.id === id)?.email !== email_now) {
        return yield* new NotWhatWasApproved({ id, what: "mailbox" });
      }
      yield* send({
        account,
        body: given(fields),
        method: "PUT",
        params: { id },
        path: "/api/mailboxes/{id}",
      });
      const { mailboxes: all } = yield* mailboxes(account).pipe(
        Effect.mapError(
          () =>
            new UnexpectedAnswer({
              reason: `mailbox ${id} was changed, but it could not be read back; look with simplelogin::mailboxes::list before changing it again`,
              service: service.service.name,
            })
        )
      );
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
  ({ account, aliases_now, email_now, id, transfer_aliases_to: to }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteMailbox);
      const { mailboxes: all } = yield* mailboxes(account);
      const known = all.find((one) => one.id === id);
      if (known?.email !== email_now || known.nb_alias !== aliases_now) {
        return yield* new NotWhatWasApproved({ id, what: "mailbox" });
      }
      if (
        to !== undefined &&
        all.find((one) => one.id === to.id)?.email !== to.email_now
      ) {
        return yield* new NotWhatWasApproved({ id: to.id, what: "mailbox" });
      }
      yield* send({
        account,
        // -1 tells SimpleLogin that the aliases go with the mailbox: those with no other one.
        body: { transfer_aliases_to: to?.id ?? -1 },
        method: "DELETE",
        params: { id },
        path: "/api/mailboxes/{id}",
      });
      return { id };
    })
);

export const describeDeleteMailboxLive = implementDescription(
  describeDeleteMailbox,
  mailboxDeletion.line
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
                    reason: "does not allow this",
                    service: service.service.name,
                    status: 403,
                  })
                )
              : Effect.succeed(found);
          })
        )
      : send({
          account,
          body: changes,
          method: "PATCH",
          params: { id },
          path: "/api/custom_domains/{id}",
        }).pipe(
          service.as(Schema.Struct({ custom_domain: Domain })),
          Effect.map(({ custom_domain }) => custom_domain)
        );
  }
);

export const domainTrashLive = implement(domainTrash, ({ account, id }) =>
  send({
    account,
    method: "GET",
    params: { id },
    path: "/api/custom_domains/{id}/trash",
  }).pipe(service.as(Trash))
);

export const getSettingsLive = implement(getSettings, ({ account }) =>
  Effect.all(
    {
      random_alias_domains: send({
        account,
        method: "GET",
        path: "/api/v2/setting/domains",
      }).pipe(service.as(Schema.Array(RandomDomain))),
      settings: send({ account, method: "GET", path: "/api/setting" }).pipe(
        service.as(Settings)
      ),
    },
    { concurrency: "unbounded" }
  )
);

export const updateSettingsLive = implement(
  updateSettings,
  ({ account, ...fields }) =>
    send({
      account,
      body: given(fields),
      method: "PATCH",
      path: "/api/setting",
    }).pipe(service.as(Settings))
);

export const listNotificationsLive = implement(
  listNotifications,
  ({ account, page = 0 }) =>
    notificationsPage(account, page).pipe(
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
    send({
      account,
      method: "POST",
      params: { id },
      path: "/api/notifications/{id}/read",
    }).pipe(Effect.as({ id }))
);
