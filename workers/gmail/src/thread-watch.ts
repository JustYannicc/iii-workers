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
      method: "GET",
      path: `${ME}/profile`,
      query: { fields: "historyId" },
    })
    .pipe(service.as(Position));

const readPage = (account: string, startHistoryId: string) =>
  service
    .send({
      account,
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
      Effect.catchTag("ServiceRefused", (error) =>
        error.status === NOT_FOUND ? Effect.undefined : Effect.fail(error)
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
      method: "GET",
      params: { id },
      path: `${ME}/threads/{id}`,
      query: { fields: "messages(id,labelIds)", format: "minimal" },
    })
    .pipe(service.as(Conversation));

export const lookAtThread = (
  { account, thread_id }: Thread,
  before: Seen<Snapshot> | undefined
) =>
  Effect.gen(function* look() {
    const named = account ?? before?.snapshot.account ?? "";
    const page =
      before === undefined ? undefined : yield* pageFor(named, before.version);
    const records = page?.history ?? [];
    // A partial page is enough to advance to its last record, never to the
    // mailbox head. A page without a usable boundary needs a fresh baseline.
    const next =
      page?.nextPageToken === undefined ? page?.historyId : records.at(-1)?.id;
    const added = records.flatMap((row) =>
      (row.messagesAdded ?? []).filter(
        ({ message }) => message.threadId === thread_id
      )
    );
    const deleted = records.some((row) =>
      row.messagesDeleted?.some(({ message }) => message.threadId === thread_id)
    );
    if (
      before !== undefined &&
      next !== undefined &&
      !deleted &&
      added.length === 0
    ) {
      return { snapshot: before.snapshot, version: next };
    }
    // Read the position first. Mail arriving between the two reads is already
    // in message_ids when history presents it on the following pass.
    const version = next ?? (yield* position(named)).historyId;
    const thread = yield* readThread(named, thread_id).pipe(
      Effect.catchTag("ServiceRefused", (error) =>
        before !== undefined && error.status === NOT_FOUND
          ? Effect.undefined
          : Effect.fail(error)
      )
    );
    if (thread === undefined) {
      const now = yield* Clock.currentTimeMillis;
      return {
        snapshot: {
          account: named,
          answer_id: before?.snapshot.answer_id ?? null,
          gone_at: new Date(now).toISOString(),
          message_ids: [],
          thread_id,
        },
        version,
      };
    }
    const known = new Set(before?.snapshot.message_ids);
    const ignored = new Set(
      added
        .filter(({ message }) => hidden(message.labelIds ?? []))
        .map(({ message }) => message.id)
    );
    const reply =
      before === undefined
        ? undefined
        : thread.messages.findLast(
            ({ id, labelIds }) =>
              !known.has(id) && !ignored.has(id) && !hidden(labelIds ?? [])
          );
    return {
      snapshot: {
        account: named,
        answer_id: reply?.id ?? before?.snapshot.answer_id ?? null,
        gone_at: null,
        message_ids: thread.messages.map(({ id }) => id),
        thread_id,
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
    now.gone_at === null && told.answer_id !== now.answer_id ? ["answered"] : [],
  quota: quotaPerAccount(),
  withAccount: (thing) =>
    service.find(thing.account).pipe(
      Effect.map((found) => ({
        owner: ownerOf(found),
        thing: { ...thing, account: found.account },
      }))
    ),
});
