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

import { notAsked } from "connect/service";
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
import { ownerOf } from "removed-accounts";
import type { Owner } from "removed-accounts";

import { messageChanged, messageReceived } from "./event-contracts.ts";
import type { MessageChanged, MessageReceived } from "./event-contracts.ts";
import { ME } from "./google.ts";
import {
  arrivalWithout,
  changeWithout,
  tellOfLostLabels,
} from "./googles-word.ts";
import { History } from "./mailbox-contracts.ts";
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

// Only what is read of a page: whatever Gmail adds to a message there one day is not asked for.
const MESSAGE = "message(id,labelIds,threadId)";
const HISTORY_FIELDS = `historyId,nextPageToken,history(id,labelsAdded(labelIds,${MESSAGE}),labelsRemoved(labelIds,${MESSAGE}),messagesAdded(${MESSAGE}),messagesDeleted(${MESSAGE}))`;

/** Where a mailbox is now, without whose it is. */
const Now = Schema.Struct({ historyId: Schema.String });

// Where the watch of one mailbox stands: whose it is (a hash of Google's id of the person, so an
// account name given to another mailbox starts afresh), the last history id read, and the next page when a
// page held no record to go on from.
const Cursor = Schema.fromJsonString(
  Schema.Struct({
    history: Schema.String,
    mailbox: Schema.String,
    page: Schema.optionalKey(Schema.String),
    // The record a look read only some arrivals of, and the messages it is done with: by id, so
    // none is passed over should Gmail list them in another order next time, or no longer all.
    begun: Schema.optionalKey(
      Schema.Struct({
        done: Schema.Array(Schema.String),
        record: Schema.String,
      })
    ),
  })
);
type Cursor = typeof Cursor.Type;

const NOT_FOUND = 404;
// Records a look reads.
const MOST_ARRIVALS = 25;
const MOST_CHANGES = 100;
// Messages a look asks Gmail about, one after another: few enough to end well inside its two
// minutes when Gmail is slow. The rest of a page, or of one record of hundreds, is the next look's.
const MOST_READ = 20;
const BETWEEN_MESSAGES = "500 millis";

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
      insteadOfTools: { reason: "watch" },
      method: "GET",
      params: { id },
      path: `${ME}/messages/{id}`,
      query: { fields: "internalDate,labelIds", format: "minimal" },
    },
    Arrival
  );

/** Where a look stopped inside a page: the last record it finished, and the one it had begun. */
interface Stopped {
  readonly finished: string | undefined;
  readonly begun: NonNullable<Cursor["begun"]>;
}

/** A page's changes, and where the look stopped when it did not read them all. */
interface Found<C> {
  readonly found: readonly C[];
  readonly stopped?: Stopped;
}

/** The messages the records say arrived, read one after another, going on in the one `begun`. */
const receivedIn = (
  records: readonly HistoryRecord[],
  account: string,
  begun: Cursor["begun"]
) =>
  Effect.gen(function* readArrivals() {
    const found: MessageReceived[] = [];
    let asked = 0;
    let finished: string | undefined;
    for (const record of records) {
      const done = new Set(begun?.record === record.id ? begun.done : []);
      for (const { message } of record.messagesAdded ?? []) {
        if (done.has(message.id) || isOwn(message.labelIds ?? [])) {
          continue;
        }
        if (asked === MOST_READ) {
          const stopped = {
            begun: { done: [...done], record: record.id },
            finished,
          };
          return { found, stopped };
        }
        if (asked > 0) {
          yield* Effect.sleep(BETWEEN_MESSAGES);
        }
        asked += 1;
        const read = yield* readArrival(message.id, account);
        done.add(message.id);
        if (read !== undefined) {
          found.push(...arrivalOf({ message, record }, account, read));
        }
      }
      finished = record.id;
    }
    return { found };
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
    ? { history: at.history, mailbox: at.mailbox, page: page.nextPageToken }
    : { history: last.id, mailbox: at.mailbox };
};

/** Where to go on after a look that stopped inside a page: after the last record it finished. */
const goOnFrom = (at: Cursor, { finished, begun }: Stopped): Cursor =>
  finished === undefined
    ? { ...at, begun }
    : { history: finished, mailbox: at.mailbox, begun };

const encode = (cursor: Cursor) =>
  Schema.encodeEffect(Cursor)(cursor).pipe(Effect.orDie);

/** Where the mailbox is now: the starting point of a first look, and of one that starts again. */
const startAt = (
  {
    mailbox,
    owner,
  }: { readonly mailbox: string; readonly owner: Owner | undefined },
  account: string,
  restarted: RestartReason | undefined
) =>
  Effect.gen(function* readWhereNowIs() {
    const { historyId } = yield* service
      .send({
        account,
        insteadOfTools: { reason: "watch" },
        method: "GET",
        path: `${ME}/profile`,
        query: { fields: "historyId" },
      })
      .pipe(service.as(Now), Effect.mapError(refusedPoll));
    return {
      changes: [],
      cursor: yield* encode({ history: historyId, mailbox }),
      owner,
      restarted,
    };
  });

const watchAccount = (account: string) =>
  service.find(account).pipe(
    // Nothing is handed on until it is known what may be: the next look starts where this one did.
    Effect.filterOrFail(
      (found) => found.agents_use !== "unknown",
      () => notAsked(service.id)
    ),
    Effect.mapError(refusedPoll)
  );

/**
 * One poll of one account's mailbox: `find` reads the event's changes out of a page's records, and
 * `without` leaves out of each what an account whose agents use Google's tools does not hand on.
 */
const pollHistory =
  <C extends Change, R>(
    find: (
      records: readonly HistoryRecord[],
      account: string,
      begun: Cursor["begun"]
    ) => Effect.Effect<Found<C>, PollFailed, R>,
    asked: {
      readonly historyTypes?: "messageAdded";
      readonly maxResults: number;
    },
    event: string,
    without: (change: C) => readonly C[]
  ) =>
  (stored: string | undefined, account: string) =>
    Effect.gen(function* readHistory() {
      const log = yield* EvlogLogger;
      const connected = yield* watchAccount(account);
      const mailbox = mailboxOf(connected.identity.id);
      // Whose the cursor is in connect, so it goes with the account; `mailbox` is whose it is at
      // Google, which a new sign-in of the same account could change.
      const whose = { mailbox, owner: ownerOf(connected) };
      if (stored === undefined) {
        return yield* startAt(whose, account, undefined);
      }
      const at = yield* Schema.decodeEffect(Cursor)(stored).pipe(
        Effect.orElseSucceed(constUndefined)
      );
      if (at === undefined || at.mailbox !== mailbox) {
        return yield* startAt(
          whose,
          account,
          at === undefined ? "token_dropped" : "account_changed"
        );
      }
      // Gmail keeps history for a week or so, rarely only hours: an id from before that answers 404.
      const page = yield* readOrGone(
        {
          account,
          insteadOfTools: { reason: "watch" },
          method: "GET",
          path: `${ME}/history`,
          query: {
            ...asked,
            fields: HISTORY_FIELDS,
            pageToken: at.page,
            startHistoryId: at.history,
          },
        },
        HistoryPage
      );
      if (page === undefined) {
        return yield* startAt(whose, account, "token_dropped");
      }
      const { found, stopped } = yield* find(
        page.history ?? [],
        account,
        at.begun
      );
      const cursor = yield* encode(
        stopped === undefined ? after(at, page) : goOnFrom(at, stopped)
      );
      // A look can span many requests. Keep Google's labels out if tools were chosen at either end.
      const latest =
        found.length === 0 ? connected : yield* watchAccount(account);
      if (
        latest.account_id !== connected.account_id ||
        latest.identity.id !== connected.identity.id
      ) {
        return yield* refusedPoll(notAsked(service.id));
      }
      const onTools =
        connected.agents_use === "tools" || latest.agents_use === "tools";
      if (latest.agents_use === "tools") {
        yield* tellOfLostLabels(event, latest);
      }
      const reported = onTools ? found.flatMap(without) : found;
      log.set({ mailbox: { account, changed: reported.length } });
      return {
        changes: reported,
        cursor,
        more: stopped !== undefined || page.nextPageToken !== undefined,
        owner: whose.owner,
      } satisfies Poll<C>;
    });

const pollReceived = pollHistory(
  receivedIn,
  { historyTypes: "messageAdded", maxResults: MOST_ARRIVALS },
  messageReceived.id,
  arrivalWithout
);
const pollChanged = pollHistory(
  (records, account) =>
    Effect.succeed({
      found: records.flatMap((record) => changedIn(record, account)),
    }),
  { maxResults: MOST_CHANGES },
  messageChanged.id,
  changeWithout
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

/** Where each mailbox was read to, which goes when the person removes its account. */
export const watchesKept = [receivedEvents.kept, changedEvents.kept];
