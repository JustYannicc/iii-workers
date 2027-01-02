import { Id } from "connect/service";
import { Clock, Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import { quotaPerAccount, watching } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";
import { ownerOf } from "removed-accounts";

import { ME } from "./google.ts";
import { History } from "./mailbox-contracts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { threadWatch } from "./thread-watch-contracts.ts";
import type { Snapshot, Thread } from "./thread-watch-contracts.ts";

const NOT_FOUND = 404;
// Google has no tool that only says whether something changed, so a watch asks the API for that alone.
const FOR_A_WATCH = { reason: "watch" } as const;
const Position = Schema.Struct({ historyId: Id });
const Page = Schema.Struct({
  history: Schema.optionalKey(Schema.Array(History)),
  historyId: Id,
  nextPageToken: Schema.optionalKey(Schema.String),
});
const Conversation = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      id: Id,
      labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
    })
  ),
});

const position = (account: string) =>
  service
    .send({
      account,
      insteadOfTools: FOR_A_WATCH,
      method: "GET",
      path: `${ME}/profile`,
      query: { fields: "historyId" },
    })
    .pipe(service.as(Position));

const readPage = (account: string, startHistoryId: string) =>
  service
    .send({
      account,
      insteadOfTools: FOR_A_WATCH,
      method: "GET",
      path: `${ME}/history`,
      query: {
        fields:
          "historyId,nextPageToken,history(id,messagesAdded(message(id,threadId,labelIds)),messagesDeleted(message(id,threadId)))",
        startHistoryId,
      },
    })
    .pipe(
      service.as(Page),
      Effect.catchTag("ServiceRefused", (refusal) =>
        refusal.status === NOT_FOUND ? Effect.undefined : Effect.fail(refusal)
      )
    );

// All looks in one watch-look invocation share its wide event. Keep the in-flight
// read there too, so the next pass always asks again, even on a quiet mailbox.
const passes = new WeakMap<object, Map<string, ReturnType<typeof readPage>>>();

const pageFor = (account: string, cursor: string) =>
  Effect.gen(function* sharePage() {
    const pass = yield* EvlogLogger;
    const pages =
      passes.get(pass) ?? new Map<string, ReturnType<typeof readPage>>();
    passes.set(pass, pages);
    const key = JSON.stringify([account, cursor]);
    const reading = pages.get(key);
    if (reading !== undefined) {
      return yield* reading;
    }
    const shared = yield* Effect.cached(readPage(account, cursor));
    pages.set(key, shared);
    return yield* shared;
  });

const excluded = new Set(["DRAFT", "SENT", "SPAM", "TRASH"]);
const hidden = (labels: readonly string[]) =>
  labels.some((label) => excluded.has(label));

const readThread = (account: string, id: string) =>
  service
    .send({
      account,
      insteadOfTools: FOR_A_WATCH,
      method: "GET",
      params: { id },
      path: `${ME}/threads/{id}`,
      query: { fields: "messages(id,labelIds)", format: "minimal" },
    })
    .pipe(service.as(Conversation));

/** What one page of the history says of the conversation. */
const changesIn = (page: typeof Page.Type | undefined, thread_id: string) => {
  const records = page?.history ?? [];
  const here = ({ message }: { message: { threadId: string } }) =>
    message.threadId === thread_id;
  return {
    added: records.flatMap(({ messagesAdded = [] }) =>
      messagesAdded.filter(here)
    ),
    deleted: records.some(({ messagesDeleted = [] }) =>
      messagesDeleted.some(here)
    ),
    // A partial page is enough to advance to its last record, never to the
    // mailbox head. A page without a usable boundary needs a fresh baseline.
    next:
      page?.nextPageToken === undefined ? page?.historyId : records.at(-1)?.id,
  };
};

/** The last message that is new, and that somebody else wrote. */
const replyIn = (
  { messages }: typeof Conversation.Type,
  before: Snapshot,
  added: ReturnType<typeof changesIn>["added"]
) => {
  const known = new Set(before.message_ids);
  const ignored = new Set(
    added
      .filter(({ message }) => hidden(message.labelIds ?? []))
      .map(({ message }) => message.id)
  );
  return messages.findLast(
    ({ id, labelIds }) =>
      !known.has(id) && !ignored.has(id) && !hidden(labelIds ?? [])
  )?.id;
};

export const lookAtThread = (
  { account, thread_id }: Thread,
  before: Seen<Snapshot> | undefined
) =>
  Effect.gen(function* look() {
    if (before === undefined) {
      const named = account ?? "";
      // Read the position first. Mail arriving between the two reads is already
      // in message_ids when history presents it on the following pass.
      const { historyId } = yield* position(named);
      const { messages } = yield* readThread(named, thread_id);
      return {
        snapshot: {
          account: named,
          answer_id: null,
          gone_at: null,
          message_ids: messages.map(({ id }) => id),
          thread_id,
        },
        version: historyId,
      };
    }
    const named = account ?? before.snapshot.account;
    const page = yield* pageFor(named, before.version);
    const { added, deleted, next } = changesIn(page, thread_id);
    if (next !== undefined && !deleted && added.length === 0) {
      return { snapshot: before.snapshot, version: next };
    }
    const version = next ?? (yield* position(named)).historyId;
    const thread = yield* readThread(named, thread_id).pipe(
      Effect.catchTag("ServiceRefused", (refusal) =>
        refusal.status === NOT_FOUND ? Effect.undefined : Effect.fail(refusal)
      )
    );
    if (thread === undefined) {
      const now = yield* Clock.currentTimeMillis;
      return {
        snapshot: {
          ...before.snapshot,
          account: named,
          gone_at: new Date(now).toISOString(),
          message_ids: [],
        },
        version,
      };
    }
    return {
      snapshot: {
        ...before.snapshot,
        account: named,
        answer_id:
          replyIn(thread, before.snapshot, added) ?? before.snapshot.answer_id,
        gone_at: null,
        message_ids: thread.messages.map(({ id }) => id),
      },
      version,
    };
  });

export const threadWatching = watching({
  contract: threadWatch,
  done: ({ gone_at }) => (gone_at === null ? undefined : "gone"),
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  look: lookAtThread,
  news: (told, now) =>
    now.gone_at === null && told.answer_id !== now.answer_id
      ? ["answered"]
      : [],
  quota: quotaPerAccount(),
  withAccount: (thing) =>
    service.find(thing.account).pipe(
      Effect.map((found) => ({
        owner: ownerOf(found),
        thing: { ...thing, account: found.account },
      }))
    ),
});
