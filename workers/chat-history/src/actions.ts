// What a person can do with a conversation beyond reading it, in two kinds that never mix:
//
// - In the assistant itself (continue, rename, move, archive, unarchive, delete, share, unshare,
//   and on the whole account: shared-links, archive-all, delete-all), through its source. The
//   source says per action whether it can (`describe`); where it cannot, the call is refused with
//   its reason and the route that could, before the source is asked. Sharing also needs the
//   person to allow exactly that call.
// - Here only (forget, forget-all): this index, and the exports the sources hold. The assistant
//   keeps its conversations.
//
// Wide events carry ids and counts, never a title, a message or a project's name.
import { Effect, Ref } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  ActionFailed,
  archive,
  archiveAll,
  continueConversation,
  deleteAll,
  forget,
  forgetAll,
  move,
  NeedsAnotherRoute,
  NeedsPersonApproval,
  NoSource,
  NotFound,
  NotPossible,
  remove,
  rename,
  share,
  sharedLinks,
  unarchive,
  unshare,
} from "./contracts.ts";
import type { Action } from "./contracts.ts";
import { Backfill } from "./embedder.ts";
import { DEFAULT_SOURCE } from "./history.ts";
import type { Source } from "./history.ts";
import { Index } from "./host.ts";
import { Imports } from "./ingest.ts";
import { settings } from "./settings.ts";
import { contractsOf, describeSource, runningSources } from "./sources.ts";
import type { Stored } from "./tables.ts";

interface Asked {
  readonly conversationId?: string;
  readonly source?: string;
  readonly title?: string;
  readonly message?: string;
  readonly project?: string;
}

/** The conversation an action names, or the account's source for one on the whole account. */
const targetOf = (input: Asked) =>
  Effect.gen(function* target() {
    if (input.conversationId === undefined) {
      return {
        conversation: null,
        source: input.source ?? DEFAULT_SOURCE,
      } as const;
    }
    const { store } = yield* Index;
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
    return { conversation: found, source: found.source } as const;
  });

/** Whether the source can do it: refused with its reason and route when it cannot. */
const mayAct = (action: Action, source: Source) =>
  Effect.gen(function* may() {
    const described = yield* describeSource(source);
    if (described === null) {
      return yield* new NoSource({ source });
    }
    const can = described.actions.find((entry) => entry.action === action);
    if (can?.state === "another-route") {
      return yield* new NeedsAnotherRoute({
        action,
        route: can.route ?? "a route this source does not name",
        source,
        why: can.why ?? "the source does not say why",
      });
    }
    if (can?.state !== "done") {
      return yield* new NotPossible({
        action,
        source,
        why: can?.why ?? `the ${source} source does not say it can`,
      });
    }
    return can;
  });

/** The index follows what the assistant did. */
const follow = (
  action: Action,
  target: { readonly conversation: Stored | null; readonly source: Source },
  input: Asked
) =>
  Effect.gen(function* followed() {
    const { store } = yield* Index;
    const { conversation } = target;
    if (conversation === null) {
      if (action === "delete-all") {
        store.forgetAll(target.source);
      }
      return;
    }
    if (action === "rename" && input.title !== undefined) {
      store.retitle(conversation.key, input.title);
      // The passages lead with the title: embed them again under the new one.
      const value = yield* settings.get;
      if (value.meaning) {
        yield* (yield* Backfill).kick;
      }
    } else if (action === "archive" || action === "unarchive") {
      store.setArchived(conversation.key, action === "archive");
    } else if (action === "delete") {
      store.forget(conversation.key);
    }
  });

const act = (action: Action, input: Asked) =>
  Effect.gen(function* actHandler() {
    const log = yield* EvlogLogger;
    log.set({ action: { action, conversation: input.conversationId ?? null } });
    const target = yield* targetOf(input);
    const { source } = target;
    yield* mayAct(action, source);
    const result = yield* call(contractsOf(source).actions[action], {
      ...(input.conversationId === undefined
        ? {}
        : { conversationId: input.conversationId }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.message === undefined ? {} : { message: input.message }),
      ...(input.project === undefined ? {} : { project: input.project }),
    }).pipe(
      Effect.catchTag("CallFailed", (failure) =>
        Effect.fail(
          failure.code === "function_not_found"
            ? new NoSource({ source })
            : new ActionFailed({
                action,
                reason: `the source did not answer (${failure.code})`,
                source,
              })
        )
      )
    );
    yield* follow(action, target, input);
    log.set({ action: { done: true, source } });
    return result;
  });

export const continueLive = implement(continueConversation, (input) =>
  act("continue", input)
);
export const renameLive = implement(rename, (input) => act("rename", input));
export const moveLive = implement(move, (input) => act("move", input));
export const archiveLive = implement(archive, (input) => act("archive", input));
export const unarchiveLive = implement(unarchive, (input) =>
  act("unarchive", input)
);
export const removeLive = implement(remove, (input) => act("delete", input));
/**
 * A share link publishes the conversation to anyone who holds it: after the source's own answer,
 * it waits for the person to allow exactly this call, once. Until that approval is available on
 * this engine, nothing is shared, and no source is asked to.
 */
export const shareLive = implement(share, (input) =>
  Effect.gen(function* shareHandler() {
    const log = yield* EvlogLogger;
    log.set({
      action: { action: "share", conversation: input.conversationId },
    });
    const { source } = yield* targetOf(input);
    yield* mayAct("share", source);
    return yield* new NeedsPersonApproval({ action: "share", source });
  })
);
export const unshareLive = implement(unshare, (input) => act("unshare", input));
export const sharedLinksLive = implement(sharedLinks, (input) =>
  act("shared-links", input)
);
export const archiveAllLive = implement(archiveAll, (input) =>
  act("archive-all", input)
);
export const deleteAllLive = implement(deleteAll, (input) =>
  act("delete-all", input)
);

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
    log.set({ forget: { forgotten: 1, source: found.source } });
    return { forgotten: 1 };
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
    // An import still running would put conversations back with its next batch: drop it first,
    // so its next call answers ImportGone and adds nothing.
    yield* Ref.update(open, (now) => {
      const next = new Map(now);
      for (const [id, entry] of now) {
        if (input.source === undefined || entry.source === input.source) {
          next.delete(id);
        }
      }
      return next;
    });
    const conversations = store.forgetAll(input.source ?? null);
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
    log.set({
      forget: { conversations, exports, notReached: notReached.length },
    });
    return { conversations, exports, notReached };
  })
);
