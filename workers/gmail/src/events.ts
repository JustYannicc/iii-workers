/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// New mail and changed mail, as the events `gmail::on-message-received` and
// `gmail::on-message-changed`. Gmail pushes changes only to a Google Cloud Pub/Sub topic, so the
// worker reads each mailbox's history from the last id it saw
// (https://developers.google.com/workspace/gmail/api/guides/sync), one request per account and
// tick, 2 of the 6,000 quota units Google gives an account a minute, while something observes.
// Each event has a poll and a cursor of its own, so new mail never waits behind a thousand messages
// archived at once.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";
import type { Change, Poll, RestartReason } from "iii-effect-adapters/changes";

import { messageChanged, messageReceived } from "./event-contracts.ts";
import type { MessageChanged, MessageReceived } from "./event-contracts.ts";
import { ME } from "./google.ts";
import { History, Profile } from "./mailbox-contracts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

type HistoryRecord = typeof History.Type;

const HistoryPage = Schema.Struct({
  history: Schema.optionalKey(Schema.Array(History)),
  historyId: Schema.String,
  nextPageToken: Schema.optionalKey(Schema.String),
});

// Where the watch of one mailbox stands: whose it is (a hash of Google's id of the person, so an
// account name given to another mailbox starts afresh), the last history id read, and the next page when a
// page held no record to go on from.
const Cursor = Schema.fromJsonString(
  Schema.Struct({
    history: Schema.String,
    mailbox: Schema.String,
    page: Schema.optionalKey(Schema.String),
  })
);
type Cursor = typeof Cursor.Type;

const NOT_FOUND = 404;
const MOST_PER_PAGE = 100;

const mailboxOf = (identity: string) =>
  createHash("sha256").update(identity).digest("hex").slice(0, 16);

const eventIdOf = (account: string, message: string, record: HistoryRecord) =>
  `${account}/${message}/${record.id}`;

const placeOf = (labels: readonly string[]): MessageReceived["place"] => {
  if (labels.includes("SPAM")) {
    return "spam";
  }
  return labels.includes("INBOX") ? "inbox" : "elsewhere";
};

/** The messages a record says arrived: not drafts, nor what was sent and is not also in the inbox. */
export const receivedIn = (
  record: HistoryRecord,
  account: string
): readonly MessageReceived[] =>
  (record.messagesAdded ?? []).flatMap(({ message }) => {
    const labels = message.labelIds ?? [];
    const own =
      labels.includes("DRAFT") ||
      (labels.includes("SENT") && !labels.includes("INBOX"));
    return own
      ? []
      : [
          {
            account,
            event_id: eventIdOf(account, message.id, record),
            label_ids: labels,
            message_id: message.id,
            place: placeOf(labels),
            thread_id: message.threadId,
          },
        ];
  });

/** The messages a record says were relabelled or deleted, each once; not drafts being written. */
export const changedIn = (
  record: HistoryRecord,
  account: string
): readonly MessageChanged[] => {
  const found = new Map<string, MessageChanged>();
  const note = (
    message: {
      readonly id: string;
      readonly labelIds?: readonly string[];
      readonly threadId: string;
    },
    change: Partial<
      Pick<MessageChanged, "kind" | "labels_added" | "labels_removed">
    >
  ) => {
    if (message.labelIds?.includes("DRAFT") === true) {
      return;
    }
    const before = found.get(message.id) ?? {
      account,
      event_id: eventIdOf(account, message.id, record),
      kind: "relabelled",
      labels_added: [],
      labels_removed: [],
      message_id: message.id,
      thread_id: message.threadId,
    };
    found.set(message.id, { ...before, ...change });
  };
  for (const { labelIds, message } of record.labelsAdded ?? []) {
    note(message, { labels_added: labelIds });
  }
  for (const { labelIds, message } of record.labelsRemoved ?? []) {
    note(message, { labels_removed: labelIds });
  }
  for (const { message } of record.messagesDeleted ?? []) {
    note(message, { kind: "deleted" });
  }
  return [...found.values()];
};

/** Where to go on after a page: its last record, or its next page when it held none. */
const after = (at: Cursor, page: typeof HistoryPage.Type): Cursor => {
  if (page.nextPageToken === undefined) {
    return { history: page.historyId, mailbox: at.mailbox };
  }
  const last = page.history?.at(-1);
  return last === undefined
    ? { ...at, page: page.nextPageToken }
    : { history: last.id, mailbox: at.mailbox };
};

const encode = (cursor: Cursor) =>
  Schema.encodeEffect(Cursor)(cursor).pipe(Effect.orDie);

/** Where the mailbox is now: the starting point of a first look, and of one that starts again. */
const startAt = (
  account: string,
  mailbox: string,
  restarted: RestartReason | undefined
) =>
  Effect.gen(function* readWhereNowIs() {
    const { historyId } = yield* service
      .send({ account, method: "GET", path: `${ME}/profile` })
      .pipe(service.as(Profile), Effect.mapError(refusedPoll));
    return {
      changes: [],
      cursor: yield* encode({ history: historyId, mailbox }),
      restarted,
    };
  });

/** One poll of one account's mailbox: `find` reads the event's changes out of each record. */
const pollHistory =
  <C extends Change>(
    find: (record: HistoryRecord, account: string) => readonly C[],
    historyTypes?: "messageAdded"
  ) =>
  (stored: string | undefined, account: string) =>
    Effect.gen(function* readHistory() {
      const log = yield* EvlogLogger;
      const { identity } = yield* service
        .find(account)
        .pipe(Effect.mapError(refusedPoll));
      const mailbox = mailboxOf(identity.id);
      if (stored === undefined) {
        return yield* startAt(account, mailbox, undefined);
      }
      const at = yield* Schema.decodeEffect(Cursor)(stored).pipe(
        Effect.orElseSucceed(constUndefined)
      );
      if (at === undefined || at.mailbox !== mailbox) {
        return yield* startAt(
          account,
          mailbox,
          at === undefined ? "token_dropped" : "account_changed"
        );
      }
      const page = yield* service
        .send({
          account,
          method: "GET",
          path: `${ME}/history`,
          query: {
            historyTypes,
            maxResults: MOST_PER_PAGE,
            pageToken: at.page,
            startHistoryId: at.history,
          },
        })
        .pipe(
          service.as(HistoryPage),
          // Gmail keeps history for a week or longer: an id from before that answers 404.
          Effect.catchTag("ServiceRefused", (error) =>
            error.status === NOT_FOUND ? Effect.undefined : Effect.fail(error)
          ),
          Effect.mapError(refusedPoll)
        );
      if (page === undefined) {
        return yield* startAt(account, mailbox, "token_dropped");
      }
      const found = (page.history ?? []).flatMap((record) =>
        find(record, account)
      );
      log.set({ mailbox: { account, changed: found.length } });
      return {
        changes: found,
        cursor: yield* encode(after(at, page)),
        more: page.nextPageToken !== undefined,
      } satisfies Poll<C>;
    });

export const pollReceived = pollHistory(receivedIn, "messageAdded");
export const pollChanged = pollHistory(changedIn);

// Every connected account with Gmail on, unless the person named some.
const watched = settings.get.pipe(
  Effect.flatMap(({ eventAccounts }) =>
    service.connected.pipe(
      Effect.map((accounts) =>
        eventAccounts.length === 0
          ? accounts
          : accounts.filter((account) => eventAccounts.includes(account))
      )
    )
  )
);

const shared = {
  attempts: settings.get.pipe(Effect.map(({ eventAttempts }) => eventAttempts)),
  dueLimit: settings.get.pipe(Effect.map(({ dueLimit }) => dueLimit)),
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  keys: watched,
};

export const receivedEvents = changes({
  ...shared,
  event: messageReceived,
  poll: pollReceived,
});

export const changedEvents = changes({
  ...shared,
  event: messageChanged,
  poll: pollChanged,
});
