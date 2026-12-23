// All chats that show a thread of T3's. A chat is followed while something happens in its thread;
// a quiet one is brought up to date once and then left alone until T3 says that it changed.
import {
  Clock,
  Context,
  Effect,
  FiberMap,
  Layer,
  Option,
  Semaphore,
  Stream,
} from "effect";
import type { IIIWorker } from "iii-effect";

import { settings } from "../settings.ts";
import type { T3Link } from "../t3/link.ts";
import { T3 } from "../t3/t3.ts";
import type { Thread } from "../t3/wire.ts";
import { isBusy, newChat, sync } from "./chat.ts";
import type { Chat } from "./chat.ts";
import { threadOf } from "./ids.ts";
import { fateOf, keepFate } from "./record.ts";
import { threadsToShow } from "./shown.ts";
import { applyChange } from "./thread.ts";
import type { ThreadView } from "./thread.ts";

export interface ChatsService {
  /** The chat of this session, whether or not anything is known about it yet. */
  readonly chatOf: (sessionId: string) => Chat;
  /** Follows the thread until nothing happens in it any more. */
  readonly follow: (chat: Chat, link: T3Link) => Effect.Effect<void>;
  /** A person deleted this chat: it is never made again. */
  readonly forget: (sessionId: string) => Effect.Effect<void, never, IIIWorker>;
}

export class Chats extends Context.Service<Chats, ChatsService>()(
  "t3-code/Chats"
) {}

/** Threads read at once when many are new. */
const AT_ONCE = 4;

const stateOf = (thread: Thread) =>
  `${thread.updatedAt} ${thread.status} ${thread.title}`;

export const chatsLayer = Layer.effect(
  Chats,
  Effect.gen(function* keepChats() {
    const t3 = yield* T3;
    const chats = new Map<string, Chat>();
    /** What T3's list said of a thread when its chat was last brought up to date. */
    const current = new Map<string, string>();
    const followed = yield* FiberMap.make<string>();
    const run = yield* FiberMap.runtime(followed)<IIIWorker>();
    const reading = yield* Semaphore.make(AT_ONCE);

    const chatFor = (threadId: string) => {
      const known = chats.get(threadId);
      if (known !== undefined) {
        return known;
      }
      const made = newChat(threadId);
      chats.set(threadId, made);
      return made;
    };

    /** From T3's snapshot to the moment nothing happens in the thread any more. */
    const keepUp = (chat: Chat, link: T3Link) =>
      Effect.gen(function* keepsUp() {
        let view: ThreadView | undefined;
        yield* link.thread(chat.threadId).pipe(
          Stream.mapEffect((sent) => {
            const next = applyChange(view, sent);
            if (next === undefined || next === view) {
              return Effect.succeed(chat.deleted);
            }
            view = next;
            return sync(chat, next).pipe(
              Effect.map(() => chat.deleted || !isBusy(chat))
            );
          }),
          Stream.takeUntil((isDone) => isDone),
          Stream.runDrain
        );
      }).pipe(
        // iii was away for a moment: read what the chat shows again and go on from there.
        Effect.tapErrorTag("CallFailed", ({ code }) =>
          Effect.logWarning(`a chat of T3 Code could not be written: ${code}`)
        ),
        Effect.onError(() =>
          Effect.sync(() => {
            chat.shown = undefined;
            current.delete(chat.threadId);
          })
        )
      );

    /**
     * Follows one thread, once at a time. What T3's list said meanwhile may have come just as the
     * thread fell quiet, so then it is looked at once more.
     */
    const start = (chat: Chat, link: T3Link, isQuiet: boolean) => {
      const work = keepUp(chat, link);
      const whole = Effect.gen(function* untilQuiet() {
        let said: string | undefined;
        do {
          said = current.get(chat.threadId);
          yield* isQuiet ? reading.withPermits(1)(work) : work;
        } while (current.get(chat.threadId) !== said && !chat.deleted);
      });
      run(chat.threadId, whole.pipe(Effect.ignore), { onlyIfMissing: true });
    };

    const follow = (chat: Chat, link: T3Link) =>
      Effect.sync(() => {
        start(chat, link, false);
      });

    /** Brings the shown threads up to date whenever T3's list changes. */
    const followAll = (link: T3Link) =>
      t3.lists.pipe(
        Stream.runForEach((list) =>
          Effect.gen(function* changed() {
            const now = yield* Clock.currentTimeMillis;
            const threads = threadsToShow(list, yield* settings.get, now);
            for (const thread of threads) {
              const said = stateOf(thread);
              if (current.get(thread.id) === said) {
                continue;
              }
              current.set(thread.id, said);
              start(chatFor(thread.id), link, thread.activeRunId === null);
            }
          })
        )
      );

    yield* t3
      .whileConnected((link) =>
        Effect.gen(function* onConnection() {
          // The threads of the last connection are read anew: T3 may have gone on without us.
          yield* FiberMap.clear(followed);
          current.clear();
          for (const chat of chats.values()) {
            if (isBusy(chat)) {
              yield* follow(chat, link);
            }
          }
          yield* followAll(link);
        })
      )
      .pipe(Effect.forkScoped);

    const service: ChatsService = {
      chatOf: (sessionId) => chatFor(threadOf(sessionId)),
      follow,
      forget: (sessionId) =>
        Effect.gen(function* forgets() {
          const fate = yield* fateOf(sessionId);
          if (Option.isNone(fate)) {
            return;
          }
          chatFor(threadOf(sessionId)).deleted = true;
          yield* keepFate(sessionId, "deleted");
        }).pipe(
          Effect.catchTag("CallFailed", ({ code }) =>
            Effect.logWarning(`a deleted chat was not written down: ${code}`)
          )
        ),
    };
    return service;
  })
);
