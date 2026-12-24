// The seam a source writes through: begin an import, add its conversations in batches, finish.
// An open import lives in this process only; if the worker restarts, the source's next call
// answers ImportGone and the source imports again. Finishing removes what a whole import no
// longer has, records the import, raises chat-history::on-conversations-changed and starts
// embedding. Wide events carry counts, never a title or a message.
import { randomUUID } from "node:crypto";

import { Context, Effect, Layer, Ref } from "effect";
import { EvlogLogger, implement, raise } from "iii-effect";

import {
  ImportGone,
  ingestAdd,
  ingestBegin,
  ingestFinish,
  OlderExport,
  onConversationsChanged,
} from "./contracts.ts";
import type { NotKept } from "./contracts.ts";
import { Backfill } from "./embedder.ts";
import type { Conversation, Source } from "./history.ts";
import { Index } from "./host.ts";
import { settings } from "./settings.ts";

interface Open {
  readonly source: Source;
  readonly file: string;
  /** When its export was uploaded (Unix milliseconds), or null when the source did not say. */
  readonly uploadedAt: number | null;
  /** Unix milliseconds of the last batch, for the hour after which it is dropped. */
  touched: number;
  readonly seen: Set<string>;
  readonly added: Set<string>;
  readonly changed: Set<string>;
  kept: number;
  /** When the newest conversation of the export was last active (Unix milliseconds). */
  newest: number;
  repeated: number;
  unchanged: number;
  messages: number;
}

export class Imports extends Context.Service<
  Imports,
  { readonly open: Ref.Ref<ReadonlyMap<string, Open>> }
>()("chat-history/Imports") {}

export const importsLive = Layer.effect(
  Imports,
  Effect.map(Ref.make<ReadonlyMap<string, Open>>(new Map()), (open) => ({
    open,
  }))
);

const opened = (importId: string) =>
  Effect.gen(function* find() {
    const { open } = yield* Imports;
    const found = (yield* Ref.get(open)).get(importId);
    if (found === undefined) {
      return yield* new ImportGone({ importId });
    }
    return found;
  });

/** How long an unfinished import is kept open after its last batch. */
const IDLE_MS = 60 * 60 * 1000;

/**
 * One open import per source: a new one replaces one still open, whose next batch or finish
 * answers ImportGone. An export uploaded before the one last imported, or before the one still
 * open, opens nothing: whichever of two is read first, the older never undoes the newer. Nor does an
 * import that started before forget-all emptied the source. An import left unfinished for an hour is
 * dropped.
 */
export const ingestBeginLive = implement(
  ingestBegin,
  ({ file, source, startedAt, uploadedAt }) =>
    Effect.gen(function* begin() {
      const log = yield* EvlogLogger;
      const { store } = yield* Index;
      const { open } = yield* Imports;
      const importId = randomUUID();
      const now = Date.now();
      if (store.wasEmptiedSince(source, startedAt, now)) {
        log.set({ ingest: { emptied: true, file, source } });
        return yield* new ImportGone({ importId });
      }
      let latest = store.lastUpload(source, now) ?? -1;
      for (const entry of (yield* Ref.get(open)).values()) {
        if (entry.source === source && now - entry.touched <= IDLE_MS) {
          latest = Math.max(latest, Math.min(entry.uploadedAt ?? -1, now));
        }
      }
      if (latest !== -1 && (uploadedAt ?? 0) < latest) {
        log.set({ ingest: { file, older: true, source } });
        return yield* new OlderExport({ file, source });
      }
      const replaced = yield* Ref.modify(open, (current) => {
        const next = new Map<string, Open>();
        let dropped = 0;
        for (const [id, entry] of current) {
          if (entry.source === source || now - entry.touched > IDLE_MS) {
            dropped += 1;
          } else {
            next.set(id, entry);
          }
        }
        next.set(importId, {
          added: new Set(),
          changed: new Set(),
          file,
          kept: 0,
          messages: 0,
          newest: 0,
          repeated: 0,
          seen: new Set(),
          source,
          touched: now,
          unchanged: 0,
          uploadedAt: uploadedAt ?? null,
        });
        return [dropped, next] as const;
      });
      log.set({ ingest: { file, importId, replaced, source } });
      return { importId };
    })
);

export const ingestAddLive = implement(
  ingestAdd,
  ({ conversations, importId }) =>
    Effect.gen(function* add() {
      const log = yield* EvlogLogger;
      const value = yield* settings.get;
      const { store } = yield* Index;
      const target = yield* opened(importId);
      const now = Date.now();
      if (target.seen.size === 0 && conversations.length > 0) {
        store.noteUpload(
          target.source,
          Math.min(target.uploadedAt ?? now, now)
        );
      }
      target.touched = now;
      // The first copy of an id wins, within a batch as across batches.
      const fresh: Conversation[] = [];
      for (const conversation of conversations) {
        target.newest = Math.max(target.newest, conversation.updatedAt);
        if (target.seen.has(conversation.id)) {
          target.repeated += 1;
        } else {
          target.seen.add(conversation.id);
          fresh.push({ ...conversation, source: target.source });
        }
      }
      const batch = store.put(fresh, value.passageCharacters);
      for (const id of batch.added) {
        target.added.add(id);
      }
      for (const id of batch.changed) {
        target.changed.add(id);
      }
      target.kept += batch.kept;
      target.unchanged += batch.unchanged;
      target.messages += batch.messages;
      log.set({
        ingest: {
          added: batch.added.length,
          changed: batch.changed.length,
          importId,
          kept: batch.kept,
          received: conversations.length,
        },
      });
      return { received: conversations.length };
    })
);

const MAX_IDS = 500;

/** How many conversations an import may remove of those a source had before it. */
const mostRemoved = (percent: number, before: number) =>
  percent === 0 ? 0 : Math.max(1, Math.floor((before * percent) / 100));

const NOTHING_LEFT: NotKept = { files: 0, otherVersions: 0, toolTexts: 0 };

export const ingestFinishLive = implement(
  ingestFinish,
  ({ importId, keepMissing, notKept = NOTHING_LEFT, skipped }) =>
    Effect.gen(function* finish() {
      const log = yield* EvlogLogger;
      const value = yield* settings.get;
      const { store } = yield* Index;
      const { open } = yield* Imports;
      const backfill = yield* Backfill;
      const target = yield* opened(importId);
      yield* Ref.update(open, (now) => {
        const next = new Map(now);
        next.delete(importId);
        return next;
      });
      const missing = store.missing(target.source, target.seen);
      // What could not be read may be the only trace of a conversation that seems to be missing, and
      // an index with newer conversations is not one this export says is out of date.
      const most =
        keepMissing || skipped > 0 || missing.newest > target.newest
          ? 0
          : mostRemoved(
              value.removeAtMostPercent,
              missing.stored - target.added.size
            );
      const removed = missing.keys.length > most ? 0 : missing.keys.length;
      const notRemoved = missing.keys.length - removed;
      if (removed > 0) {
        store.remove(missing.keys);
      }
      store.recordImport({
        at: Date.now(),
        file: target.file,
        kept: target.kept,
        notKept,
        notRemoved,
        skipped,
        source: target.source,
        uploadedAt: target.uploadedAt,
      });
      if (value.meaning) {
        yield* backfill.kick;
      }
      const event = {
        added: target.added.size,
        changed: target.changed.size,
        conversationIds: [...target.added, ...target.changed].slice(0, MAX_IDS),
        file: target.file,
        removed,
        source: target.source,
      };
      if (event.added + event.changed + event.removed > 0) {
        // Nobody observing is fine. A raise that fails never fails the import: it is said on this
        // import's wide event with the engine's code, and the event is not raised again.
        yield* raise(onConversationsChanged, event).pipe(
          Effect.catchTag("CallFailed", ({ code, message }) =>
            Effect.sync(() => {
              log.set({ on_changed: { code, raised: false } });
            }).pipe(
              Effect.andThen(
                Effect.logWarning(
                  `chat-history::on-conversations-changed was not raised (${code}): ${message}`
                )
              )
            )
          )
        );
      }
      const result = {
        conversations: {
          added: event.added,
          changed: event.changed,
          kept: target.kept,
          notRemoved,
          removed,
          repeated: target.repeated,
          unchanged: target.unchanged,
        },
        file: target.file,
        meaning: value.meaning ? ("embedding" as const) : ("off" as const),
        messages: target.messages,
        notKept,
        skipped,
        source: target.source,
      };
      log.set({
        ingest: { importId, ...result.conversations, notKept, skipped },
      });
      return result;
    })
);

export const onConversationsChangedLive = implement(
  onConversationsChanged,
  (event) =>
    Effect.gen(function* raised() {
      const log = yield* EvlogLogger;
      log.set({
        changed: {
          added: event.added,
          changed: event.changed,
          removed: event.removed,
          source: event.source,
        },
      });
      return event;
    })
);
