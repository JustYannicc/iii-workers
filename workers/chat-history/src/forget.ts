// Forgetting: this index, and the exports the sources hold. The assistant keeps its conversations.
// Wide events carry ids and counts, never a title or a message.
import { Effect, Ref } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { forget, forgetAll, NotFound } from "./contracts.ts";
import { Index } from "./host.ts";
import { Imports } from "./ingest.ts";
import { contractsOf, describeSource, runningSources } from "./sources.ts";

export const forgetLive = implement(forget, (input) =>
  Effect.gen(function* forgetOne() {
    const log = yield* EvlogLogger;
    const { store } = yield* Index;
    log.set({ forget: { conversation: input.conversationId } });
    const found = store.conversation(
      input.source ?? null,
      input.conversationId
    );
    if (found === null) {
      return yield* new NotFound({
        conversationId: input.conversationId,
        messageId: null,
        source: input.source ?? null,
      });
    }
    store.forget(found.key);
    const described = yield* describeSource(found.source);
    const exports = described?.exports?.length ?? null;
    log.set({ forget: { exports, forgotten: 1, source: found.source } });
    return { exports, forgotten: 1 };
  })
);

export const forgetAllLive = implement(forgetAll, (input) =>
  Effect.gen(function* forgetEverything() {
    const log = yield* EvlogLogger;
    const { store } = yield* Index;
    const { open } = yield* Imports;
    const sources =
      input.source === undefined
        ? [...new Set([...store.sources(), ...(yield* runningSources)])]
        : [input.source];
    // Each source deletes the exports it holds. One that does not answer keeps them, and is
    // named, so nobody is told everything is gone when it is not.
    let exports = 0;
    const notReached: { reason: string; source: string }[] = [];
    for (const source of sources) {
      const answer = yield* Effect.result(
        call(contractsOf(source).forgetExports, {})
      );
      if (answer._tag === "Success") {
        exports += answer.success.deleted;
      } else {
        notReached.push({
          reason:
            answer.failure._tag === "CallFailed" &&
            answer.failure.code === "function_not_found"
              ? "the source is not running"
              : `the source did not delete its exports (${answer.failure.message})`,
          source,
        });
      }
    }
    // An import still running would put conversations back with its next batch: drop it before the
    // index is emptied, so its next call answers ImportGone and adds nothing. One still reading its
    // export has not opened yet: it started before the index was emptied, so ingest::begin refuses
    // it, whether or not the source could delete its exports.
    yield* Ref.update(open, (now) => {
      const next = new Map(now);
      for (const [id, entry] of now) {
        if (input.source === undefined || entry.source === input.source) {
          next.delete(id);
        }
      }
      return next;
    });
    const conversations = store.forgetAll(input.source ?? null, Date.now());
    log.set({
      forget: { conversations, exports, notReached: notReached.length },
    });
    return { conversations, exports, notReached };
  })
);
