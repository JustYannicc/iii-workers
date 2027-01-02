// What goes after a while: finished runs from the list, and with one that read mail or tickets
// its whole conversation, since what strangers wrote to the person stands in it.
import { Clock, Effect, Option, Schema } from "effect";
import { call, saidOnce } from "iii-effect";

import { settings } from "../settings.ts";
import { chatStartedBy } from "./agent-chat.ts";
import { getSession, harnessDelete, sessionList } from "./harness.ts";
import type { Message } from "./message.ts";
import { START_CHAT } from "./next.ts";
import { readsPrivately } from "./private-reads.ts";
import { chatOf, messagesOf, stop } from "./runs.ts";
import { Store } from "./store.ts";
import type { Ended } from "./store.ts";

const DAY = 24 * 60 * 60 * 1000;
/** Thirty days at the latest from the first mail: a day is left for an engine that is off just then. */
const MOST_PRIVATE_DAYS = 29;
const TOO_LONG =
  "It waited for 29 days, and what it read is not kept any longer.";

/** Whether the conversation is gone; one that is being deleted is looked at again the next time. */
const isChatGone = (chat: string) =>
  Effect.gen(function* deleteChat() {
    if ((yield* call(getSession, { session_id: chat })) === null) {
      return true;
    }
    const { status } = yield* call(harnessDelete, { session_id: chat });
    return status === "completed";
  });

const readStarted = Schema.decodeUnknownOption(
  Schema.Struct({ chat: Schema.String })
);

/** Whether somebody wrote on in a chat that a run started: its first message is the run's own. */
const isWrittenIn = (messages: readonly Message[]): boolean =>
  messages.filter(
    ({ byHarness, role }) => role === "user" && byHarness !== true
  ).length > 1;

/**
 * Whether a chat that a run started is the person's by now: they wrote in it, or opened a side chat beside
 * it, which would be deleted along with it. Any side chat counts: only a person opens one here.
 */
const isThePersons = (chat: string) =>
  Effect.gen(function* lookForPerson() {
    if (isWrittenIn(yield* messagesOf(chat))) {
      return true;
    }
    const { sessions } = yield* call(sessionList, {
      limit: 1,
      metadata: { side_chat_of: chat },
    });
    return sessions.length > 0;
  });

/**
 * The chats this run started, by ids worked out here: what stands in its chat only says which of its calls
 * started one, never which chat that was.
 */
const startedBy = (run: Ended, messages: readonly Message[]) =>
  Effect.gen(function* workOutIds() {
    const ids: string[] = [];
    for (const { details, function_call_id, function_id } of messages) {
      if (function_id === START_CHAT && function_call_id !== undefined) {
        const own = chatStartedBy(run, function_call_id);
        const said = Option.getOrUndefined(readStarted(details))?.chat;
        if (said !== undefined && said !== own) {
          yield* Effect.logWarning(
            `A run of ${run.automation} names a chat that it did not start: that one stays`
          );
        }
        ids.push(own);
      }
    }
    return ids;
  });

/** The chats a run started go like its own, but for one that is the person's by now. */
const areItsChatsGone = (run: Ended) =>
  Effect.gen(function* deleteStarted() {
    const chat = chatOf(run);
    if ((yield* call(getSession, { session_id: chat })) === null) {
      return true;
    }
    const started = yield* startedBy(run, yield* messagesOf(chat));
    // Where it cannot be told whose one is, that one stays and so does the run's own chat, until the next look.
    const gone = yield* Effect.all(
      started.map((about) =>
        Effect.gen(function* deleteAbout() {
          const isThere =
            (yield* call(getSession, { session_id: about })) !== null;
          return !isThere || (yield* isThePersons(about))
            ? true
            : yield* isChatGone(about);
        })
      )
    );
    return gone.every(Boolean);
  });

const forgetOne = (run: Ended, now: number, keepDays: number) =>
  Effect.gen(function* forgetRun() {
    const store = yield* Store;
    if (run.readPrivately !== true) {
      if (run.endedAt < now - keepDays * DAY) {
        yield* store.forget(run);
      }
      return;
    }
    const days = Math.min(keepDays, MOST_PRIVATE_DAYS);
    // The record goes last: it is what says that there is a chat to delete.
    const chat = chatOf(run);
    // The ones it started first: only its own chat says which they are.
    if (
      run.startedAt < now - days * DAY &&
      (yield* areItsChatsGone(run)) &&
      (yield* isChatGone(chat))
    ) {
      yield* store.forget(run);
    }
  }).pipe(saidOnce(`clearing away an old run of ${run.automation}`));

/** Runs that ended long ago go, and one that waits with mail in its chat ends in time to. */
export const tidy = Effect.gen(function* tidyRuns() {
  const store = yield* Store;
  const { keepDays } = yield* settings.get;
  const now = yield* Clock.currentTimeMillis;
  for (const automation of yield* store.automations) {
    for (const run of yield* store.live(automation.id)) {
      const isTooLong = run.startedAt < now - MOST_PRIVATE_DAYS * DAY;
      if (isTooLong && readsPrivately(run.steps)) {
        yield* stop(run, TOO_LONG);
      }
    }
    for (const run of yield* store.over(automation.id)) {
      yield* forgetOne(run, now, keepDays);
    }
  }
});
