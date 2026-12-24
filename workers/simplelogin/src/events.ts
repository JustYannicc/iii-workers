// SimpleLogin's changes as iii events. It sends no webhooks, so each event polls its API while
// something observes it; `changes()` keeps the clock and the cursor. Three ride on the alias list,
// which SimpleLogin orders pinned first, then by the later of an alias's creation and its latest
// mail; the notification event reads the notifications, unread first, newest first.
import { Effect } from "effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";
import { forgetsRemoved } from "removed-accounts";

import {
  onAccountRemoved,
  onAliasActivity,
  onAliasCreated,
  onContactCreated,
  onNotification,
} from "./contracts.ts";
import type { AliasActivity } from "./contracts.ts";
import { advance, answer, begin, iso, readBack } from "./polling.ts";
import type { Found, Page } from "./polling.ts";
import {
  activitiesPage,
  aliasesPage,
  contactsPage,
  notificationsPage,
} from "./requests.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { nextPage } from "./shapes.ts";
import type { Alias } from "./shapes.ts";

/** The later of an alias's creation and its latest mail: what SimpleLogin orders the list by. */
const recency = (alias: Alias) =>
  Math.max(alias.creation_timestamp, alias.latest_activity?.timestamp ?? 0);

/** A page of a list SimpleLogin pages by 20: a full one may have another after it. */
const byTwenty = <A>(items: readonly A[]): Page<A> => ({
  items,
  more: nextPage(0, items.length) !== null,
});

/** The aliases with mail at or after `since`, whose activity or contacts may hold news. */
const withMailSince = (aliases: readonly Alias[], since: number) =>
  aliases.filter((alias) => (alias.latest_activity?.timestamp ?? -1) >= since);

// A poll of the alias list: the first only marks where now is; the next ones read back to the
// mark and hand the aliases read to `collect`. Pinned aliases come first whatever their age, so
// neither stops at one.
const aliasPoll =
  <C, E extends { readonly message: string }, R>(
    event: string,
    collect: (
      account: string,
      since: number,
      aliases: readonly Alias[]
    ) => Effect.Effect<readonly Found<C>[], E, R>
  ) =>
  (stored: string | undefined) =>
    Effect.gen(function* pollAliases() {
      const { account, mark, owner, restarted } = yield* begin(stored);
      const page = (index: number) =>
        aliasesPage(account, { page: index }).pipe(
          Effect.map(({ aliases }) => byTwenty(aliases))
        );
      const aliases = yield* readBack(
        page,
        (alias) =>
          !alias.pinned && (mark === undefined || recency(alias) < mark.at)
      ).pipe(Effect.mapError(refusedPoll));
      const read = aliases.map(recency);
      if (mark === undefined) {
        const now = { account, at: Math.max(0, ...read), seen: null };
        return yield* answer<C>(
          event,
          { mark: now, owner },
          [],
          true,
          restarted
        );
      }
      const found = yield* collect(account, mark.at, aliases).pipe(
        Effect.mapError(refusedPoll)
      );
      const next = advance(mark, found, read);
      return yield* answer(
        event,
        { mark: next.mark, owner },
        next.changes,
        false
      );
    });

// SimpleLogin's action, and the kind the event names; any other action is left out.
const KINDS = new Map<string, AliasActivity["kind"]>([
  ["block", "blocked"],
  ["bounced", "bounced"],
  ["forward", "forwarded"],
  ["reply", "replied"],
]);

/** Mail at the aliases with mail since the mark, read from each one's activity. */
export const pollAliasActivity = aliasPoll(
  onAliasActivity.id,
  (account, since, aliases) =>
    Effect.forEach(withMailSince(aliases, since), (alias) =>
      readBack(
        (page) =>
          activitiesPage(account, alias.id, page).pipe(Effect.map(byTwenty)),
        (activity) => activity.timestamp < since
      ).pipe(
        Effect.map((read) => {
          // Oldest first, so the nth of a second and action is the nth on every poll.
          const counted = new Map<string, number>();
          return read.toReversed().flatMap((activity) => {
            const kind = KINDS.get(activity.action);
            if (kind === undefined || activity.timestamp < since) {
              return [];
            }
            const key = `${activity.timestamp}/${activity.action}`;
            const nth = counted.get(key) ?? 0;
            counted.set(key, nth + 1);
            const change = {
              account,
              alias_id: alias.id,
              at: iso(activity.timestamp),
              event_id: `${account}/${alias.id}/${key}/${nth}`,
              kind,
            };
            return [{ change, ts: activity.timestamp }];
          });
        })
      )
    ).pipe(Effect.map((each) => each.flat()))
);

/** Aliases made since the mark. */
export const pollAliasCreated = aliasPoll(
  onAliasCreated.id,
  (account, since, aliases) =>
    Effect.succeed(
      aliases
        .filter((alias) => alias.creation_timestamp >= since)
        .map((alias) => ({
          change: {
            account,
            alias_id: alias.id,
            at: iso(alias.creation_timestamp),
            event_id: `${account}/alias/${alias.id}`,
          },
          ts: alias.creation_timestamp,
        }))
    )
);

/** Contacts made since the mark at the aliases with mail since then: someone new wrote. */
export const pollContactCreated = aliasPoll(
  onContactCreated.id,
  (account, since, aliases) =>
    Effect.forEach(withMailSince(aliases, since), (alias) =>
      readBack(
        (page) =>
          contactsPage(account, alias.id, page).pipe(Effect.map(byTwenty)),
        (contact) => contact.creation_timestamp < since
      ).pipe(
        Effect.map((read) =>
          read
            .filter((contact) => contact.creation_timestamp >= since)
            .map((contact) => ({
              change: {
                account,
                alias_id: alias.id,
                at: iso(contact.creation_timestamp),
                contact_id: contact.id,
                event_id: `${account}/contact/${contact.id}`,
              },
              ts: contact.creation_timestamp,
            }))
        )
      )
    ).pipe(Effect.map((each) => each.flat()))
);

/**
 * Notifications posted since the mark, by id: SimpleLogin words their times only as "2 minutes
 * ago". It lists the unread first, so a new one already read sits among the read: reading back
 * stops at the first read one older than the mark.
 */
export const pollNotifications = (stored: string | undefined) =>
  Effect.gen(function* pollNotes() {
    const { account, mark, owner, restarted } = yield* begin(stored);
    const page = (index: number) =>
      notificationsPage(account, index).pipe(
        Effect.map(({ more, notifications }) => ({
          items: notifications,
          more,
        }))
      );
    // The first poll reads back to the newest read one too, so none it skipped comes up later.
    const read = yield* readBack(
      page,
      (notification) =>
        notification.read && (mark === undefined || notification.id < mark.at)
    ).pipe(Effect.mapError(refusedPoll));
    const found = read.map((notification) => ({
      change: {
        account,
        event_id: `${account}/notification/${notification.id}`,
        notification_id: notification.id,
      },
      ts: notification.id,
    }));
    if (mark === undefined) {
      const now = {
        account,
        at: Math.max(0, ...found.map(({ ts }) => ts)),
        seen: null,
      };
      return yield* answer(
        onNotification.id,
        { mark: now, owner },
        [],
        true,
        restarted
      );
    }
    const next = advance(mark, found);
    return yield* answer(
      onNotification.id,
      { mark: next.mark, owner },
      next.changes,
      false
    );
  });

// How often, how many tries a change gets, and how many may wait: settings, shared by the four.
const looks = {
  attempts: settings.get.pipe(
    Effect.map(({ event_attempts }) => event_attempts)
  ),
  dueLimit: settings.get.pipe(Effect.map(({ due_limit }) => due_limit)),
  every: settings.get.pipe(
    Effect.map(({ poll_seconds }) => `${poll_seconds} seconds` as const)
  ),
};

/** The events and the polls behind them. */
export const events = [
  changes({ event: onAliasActivity, ...looks, poll: pollAliasActivity }),
  changes({ event: onAliasCreated, ...looks, poll: pollAliasCreated }),
  changes({ event: onContactCreated, ...looks, poll: pollContactCreated }),
  changes({ event: onNotification, ...looks, poll: pollNotifications }),
];

/** What is kept about an account goes when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: events.map(({ kept }) => kept),
  service: service.service,
});
