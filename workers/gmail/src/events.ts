/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// New mail and changed mail, as the events `gmail::on-message-received` and
// `gmail::on-message-changed`. Gmail pushes changes only to a Google Cloud Pub/Sub topic, so the
// worker reads each mailbox's history from the last id it saw
// (https://developers.google.com/workspace/gmail/api/guides/sync), one request per account and
// tick, 2 of the 6,000 quota units Google gives an account a minute, while something observes. The
// history has no times, so each message that arrived is one more request, for its time alone (20
// units), one after another with a pause: a week of waiting mail takes a third of the account's
// units while it is read, never all of them.
// Each event has a poll and a cursor of its own, so new mail never waits behind a thousand messages
// archived at once.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";
import type {
  Change,
  Poll,
  PollFailed,
  RestartReason,
} from "iii-effect-adapters/changes";

import { messageChanged, messageReceived } from "./event-contracts.ts";
import type { MessageChanged, MessageReceived } from "./event-contracts.ts";
import { ME } from "./google.ts";
import { History, Profile } from "./mailbox-contracts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

type HistoryRecord = typeof History.Type;
interface Added {
  readonly message: NonNullable<
    HistoryRecord["messagesAdded"]
  >[number]["message"];
  readonly record: HistoryRecord;
}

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
// Records a look reads: of arrivals as many as a look raises, since each costs a request of its own.
const MOST_ARRIVALS = 25;
const MOST_CHANGES = 100;
const BETWEEN_MESSAGES = "500 millis";
// A look has two minutes. Past this many messages, the rest go out without their time: one record
// of hundreds would otherwise never be read to its end.
const MOST_TIMED = 80;

// The two fields asked for, so no first words of a message come with them.
const Arrival = Schema.Struct({
  internalDate: Schema.optionalKey(Schema.String),
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
});

const mailboxOf = (identity: string) =>
  createHash("sha256").update(identity).digest("hex").slice(0, 16);

/** Gmail's milliseconds as a time; none for what is no time, which never holds the message back. */
const timeOf = (internalDate: string | undefined) => {
  const at = new Date(Number(internalDate ?? Number.NaN));
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
};

const eventIdOf = (account: string, message: string, record: HistoryRecord) =>
  `${account}/${message}/${record.id}`;

const placeOf = (labels: readonly string[]): MessageReceived["place"] => {
  if (labels.includes("SPAM")) {
    return "spam";
  }
  return labels.includes("INBOX") ? "inbox" : "elsewhere";
};

/** The person's own writing: a draft, or a message sent that is not also in the inbox. */
const isOwn = (labels: readonly string[]) =>
  labels.includes("DRAFT") ||
  (labels.includes("SENT") && !labels.includes("INBOX"));

/** One of Gmail's answers, or nothing when it says 404: the history or the message is gone. */
const readOrGone = <A>(
  request: Parameters<typeof service.send>[0],
  answer: Schema.Codec<A, unknown>
) =>
  service.send(request).pipe(
    service.as(answer),
    Effect.catchTag("ServiceRefused", (refusal) =>
      refusal.status === NOT_FOUND ? Effect.undefined : Effect.fail(refusal)
    ),
    Effect.mapError(refusedPoll)
  );

/** The event of a message that arrived, or none when it is the person's own writing. */
const arrivalOf = (
  { message, record }: Added,
  account: string,
  read: typeof Arrival.Type
): readonly MessageReceived[] => {
  // What the history says it arrived with; what it has now only where the history did not say.
  const labels = message.labelIds ?? read.labelIds ?? [];
  if (isOwn(labels)) {
    return [];
  }
  const arrived: MessageReceived = {
    account,
    event_id: eventIdOf(account, message.id, record),
    label_ids: labels,
    message_id: message.id,
    place: placeOf(labels),
    thread_id: message.threadId,
  };
  const at = timeOf(read.internalDate);
  return [at === undefined ? arrived : { ...arrived, at }];
};

/** A message's time and labels; undefined when it was deleted for good since. */
const readArrival = (id: string, account: string) =>
  readOrGone(
    {
      account,
      method: "GET",
      params: { id },
      path: `${ME}/messages/{id}`,
      query: { fields: "internalDate,labelIds", format: "minimal" },
    },
    Arrival
  );

/** The messages the records say arrived, read one after another. */
const receivedIn = (records: readonly HistoryRecord[], account: string) =>
  Effect.gen(function* readArrivals() {
    const found: MessageReceived[] = [];
    let timed = 0;
    for (const record of records) {
      for (const { message } of record.messagesAdded ?? []) {
        if (isOwn(message.labelIds ?? [])) {
          continue;
        }
        if (timed >= MOST_TIMED) {
          found.push(...arrivalOf({ message, record }, account, {}));
          continue;
        }
        if (timed > 0) {
          yield* Effect.sleep(BETWEEN_MESSAGES);
        }
        timed += 1;
        const read = yield* readArrival(message.id, account);
        if (read !== undefined) {
          found.push(...arrivalOf({ message, record }, account, read));
        }
      }
    }
    return found;
  });

/** The messages a record says were relabelled or deleted, each once; not drafts being written. */
const changedIn = (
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

/** One poll of one account's mailbox: `find` reads the event's changes out of a page's records. */
const pollHistory =
  <C extends Change, R>(
    find: (
      records: readonly HistoryRecord[],
      account: string
    ) => Effect.Effect<readonly C[], PollFailed, R>,
    asked: {
      readonly historyTypes?: "messageAdded";
      readonly maxResults: number;
    }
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
      // Gmail keeps history for a week or longer: an id from before that answers 404.
      const page = yield* readOrGone(
        {
          account,
          method: "GET",
          path: `${ME}/history`,
          query: {
            ...asked,
            pageToken: at.page,
            startHistoryId: at.history,
          },
        },
        HistoryPage
      );
      if (page === undefined) {
        return yield* startAt(account, mailbox, "token_dropped");
      }
      const found = yield* find(page.history ?? [], account);
      log.set({ mailbox: { account, changed: found.length } });
      return {
        changes: found,
        cursor: yield* encode(after(at, page)),
        more: page.nextPageToken !== undefined,
      } satisfies Poll<C>;
    });

const pollReceived = pollHistory(receivedIn, {
  historyTypes: "messageAdded",
  maxResults: MOST_ARRIVALS,
});
const pollChanged = pollHistory(
  (records, account) =>
    Effect.succeed(records.flatMap((record) => changedIn(record, account))),
  { maxResults: MOST_CHANGES }
);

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
