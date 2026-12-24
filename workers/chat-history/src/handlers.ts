// Reading, listing, status and import. Import goes to the source's
// own worker (src/sources.ts). Wide events carry ids, counts and file names, never a title or a
// message: the conversations are as private as anything a person has.
import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import {
  ImportFailed,
  importConversations,
  list,
  NoSource,
  NotFound,
  read,
  status,
} from "./contracts.ts";
import { wantedModel } from "./embedder.ts";
import { DEFAULT_SOURCE } from "./history.ts";
import { Index } from "./host.ts";
import { settings } from "./settings.ts";
import { filterOf, info, iso } from "./shapes.ts";
import { contractsOf, describeSource, runningSources } from "./sources.ts";

export const readLive = implement(read, (input) =>
  Effect.gen(function* readHandler() {
    const log = yield* EvlogLogger;
    const value = yield* settings.get;
    const { store } = yield* Index;
    const source = input.source ?? null;
    log.set({ read: { conversation: input.conversationId, source } });
    const conversation = store.conversation(source, input.conversationId);
    if (conversation === null) {
      return yield* new NotFound({
        conversationId: input.conversationId,
        messageId: null,
        source,
      });
    }
    let offset = input.offset ?? 0;
    if (input.fromMessage !== undefined) {
      const at = store.position(conversation.key, input.fromMessage);
      if (at === null) {
        return yield* new NotFound({
          conversationId: input.conversationId,
          messageId: input.fromMessage,
          source: conversation.source,
        });
      }
      // One message earlier, so a hit in an answer comes with its question.
      offset = Math.max(0, at - 1);
    }
    const limit = input.limit ?? value.readLimit;
    const messages = store.messages(conversation.key, offset, limit);
    const end = offset + messages.length;
    log.set({ read: { messages: messages.length, offset } });
    return {
      conversation: info(conversation),
      messages: messages.map((message) => ({
        ...message,
        createdAt: message.createdAt === null ? null : iso(message.createdAt),
      })),
      nextOffset: end < conversation.messages ? end : null,
      offset,
    };
  })
);

export const listLive = implement(list, (input) =>
  Effect.gen(function* listHandler() {
    const log = yield* EvlogLogger;
    const { store } = yield* Index;
    const filter = yield* filterOf(input);
    const offset = input.offset ?? 0;
    const { rows, total } = store.list(filter, offset, input.limit ?? 20);
    const end = offset + rows.length;
    log.set({ list: { offset, returned: rows.length, total } });
    return {
      conversations: rows.map(info),
      nextOffset: end < total ? end : null,
      total,
    };
  })
);

export const statusLive = implement(status, () =>
  Effect.gen(function* statusHandler() {
    const value = yield* settings.get;
    const { store } = yield* Index;
    const model = store.currentModel(wantedModel(value));
    const { embedded, passages } = store.coverage(model);
    const names = [
      ...new Set([...store.sources(), ...(yield* runningSources)]),
    ].toSorted();
    const described = yield* Effect.forEach(names, describeSource, {
      concurrency: 4,
    });
    const held = new Map(store.status(names).map((row) => [row.source, row]));
    return {
      meaning: { embedded, model, on: value.meaning, passages },
      sources: names.map((source, index) => {
        const row = held.get(source);
        return {
          conversations: row?.conversations ?? 0,
          lastImport:
            row?.lastImport === null || row === undefined
              ? null
              : { at: iso(row.lastImport.at), file: row.lastImport.file },
          messages: row?.messages ?? 0,
          newest:
            row?.newest === null || row === undefined ? null : iso(row.newest),
          running: described[index] ?? null,
          source,
        };
      }),
    };
  })
);

/** How long an import may take: a whole account's export, read and handed over in batches. */
export const IMPORT_TIMEOUT = "30 minutes";

/** A source that did not answer: not running, or failing on its own. */
const sourceDown = (source: string) => (failure: CallFailed) =>
  failure.code === "function_not_found"
    ? new NoSource({ source })
    : new ImportFailed({
        file: null,
        reason: `the source did not answer (${failure.code})`,
        source,
      });

export const importLive = implement(importConversations, (input) =>
  Effect.gen(function* importHandler() {
    const log = yield* EvlogLogger;
    const source = input.source ?? DEFAULT_SOURCE;
    log.set({ import: { source } });
    const { store } = yield* Index;
    const notBefore = store.lastUpload(source);
    const result = yield* call(
      contractsOf(source).import,
      {
        ...(input.file === undefined ? {} : { file: input.file }),
        ...(input.keepMissing === undefined
          ? {}
          : { keepMissing: input.keepMissing }),
        ...(notBefore === null ? {} : { notBefore }),
      },
      // A real account's export takes minutes to read and hand over, past the engine's default.
      { timeout: IMPORT_TIMEOUT }
    ).pipe(
      Effect.catchTag("CallFailed", (failure) =>
        Effect.fail(sourceDown(source)(failure))
      )
    );
    log.set({ import: { ...result.conversations, file: result.file } });
    return result;
  })
);
