// All chats that show a thread of T3's. A chat is followed while something happens in its thread;
// a quiet one is brought up to date once and then left alone until T3 says that it changed.
import {
  Clock,
  Context,
  Effect,
  FiberMap,
  Layer,
  Option,
  Schedule,
  Semaphore,
  Stream,
} from "effect";
import { saidOnce, sayingChanges } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { settings } from "../settings.ts";
import type { T3Link } from "../t3/link.ts";
import type { T3List } from "../t3/list.ts";
import { T3 } from "../t3/t3.ts";
import type { Thread } from "../t3/wire.ts";
import {
  copiesShown,
  endUnbegun,
  isBusy,
  newChat,
  putAway,
  sync,
} from "./chat.ts";
import type { Chat } from "./chat.ts";
import { sessionOf, threadOf } from "./ids.ts";
import { fateOf, keepFate } from "./record.ts";
import { threadsToShow } from "./shown.ts";
import { applyChange } from "./thread.ts";
import type { ThreadView } from "./thread.ts";

export interface ChatsService {
  /** The chat of this session, whether or not anything is known about it yet. */
  readonly chatOf: (sessionId: string) => Chat;
  /** Follows the thread until nothing happens in it any more. */
  readonly follow: (chat: Chat, link: T3Link) => Effect.Effect<void>;
  /** Ends a turn that could not begin, with a sentence for the person. */
  readonly giveUp: (
    chat: Chat,
    turnId: string,
    why: string
  ) => Effect.Effect<void>;
  /** A person deleted this chat: it is never made again. */
  readonly forget: (sessionId: string) => Effect.Effect<void, never, IIIWorker>;
}

export class Chats extends Context.Service<Chats, ChatsService>()(
  "t3-code/Chats"
) {}

/** How long T3's list has to be still before quiet threads are looked at. */
const CALM = "1 second";

/** How soon a chat is tried again that could not be written. */
const AGAIN = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("15 seconds"),
]);

const isAway = ({ _tag }: { readonly _tag: string }) => _tag === "CallFailed";

/** Threads read at once when many are new. */
const AT_ONCE = 4;

const stateOf = (thread: Thread) =>
  `${thread.updatedAt} ${thread.status} ${thread.title}`;

/** The threads to show now, by the settings as they are now. */
const wanted = (list: T3List) =>
  Effect.gen(function* choosing() {
    const now = yield* Clock.currentTimeMillis;
    return threadsToShow(list, yield* settings.get, now);
  });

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
          Stream.map((sent) => {
            const before = view;
            view = applyChange(view, sent);
            return view === before ? undefined : view;
          }),
          Stream.filter((next) => next !== undefined),
          // While one is written, only the newest of the next ones counts.
          Stream.buffer({ capacity: 1, strategy: "sliding" }),
          Stream.mapEffect((next) =>
            sync(chat, next).pipe(
              Effect.map(() => chat.deleted || !isBusy(chat))
            )
          ),
          Stream.takeUntil((isDone) => isDone),
          Stream.runDrain
        );
      }).pipe(
        // iii was away for a moment: read what the chat shows again and go on from there.
        sayingChanges("writing a chat of T3 Code", { say: "kind" }),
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
        } while (
          !chat.deleted &&
          (isBusy(chat) || current.get(chat.threadId) !== said)
        );
      });
      const lasting = whole.pipe(
        // iii was away for a moment: nothing in T3 may change to bring the chat up to date later.
        Effect.retry({ schedule: AGAIN, while: isAway }),
        // Swallowed on purpose: T3 no longer has the thread, or the next connection reads it anew.
        Effect.ignore
      );
      run(chat.threadId, lasting, { onlyIfMissing: true });
    };

    const follow = (chat: Chat, link: T3Link) =>
      Effect.sync(() => {
        start(chat, link, false);
      });

    const lookAt = (threads: readonly Thread[], link: T3Link) =>
      Effect.sync(() => {
        for (const thread of threads) {
          const said = stateOf(thread);
          if (current.get(thread.id) !== said) {
            current.set(thread.id, said);
            start(chatFor(thread.id), link, thread.activeRunId === null);
          }
        }
      });

    /** A thread at work is shown at once. */
    const followWork = (link: T3Link) =>
      t3.lists.pipe(
        Stream.runForEach((list) =>
          wanted(list).pipe(
            Effect.flatMap((threads) =>
              lookAt(
                threads.filter(({ activeRunId }) => activeRunId !== null),
                link
              )
            )
          )
        )
      );

    /** Takes the copies out of iii's list whose threads are not among the latest any more. */
    const tidy = (threads: readonly Thread[]) =>
      Effect.gen(function* tidying() {
        const kept = new Set(threads.map(({ id }) => sessionOf(id)));
        for (const sessionId of yield* copiesShown) {
          const threadId = threadOf(sessionId);
          const chat = chats.get(threadId);
          const isInUse =
            FiberMap.hasUnsafe(followed, threadId) ||
            (chat !== undefined && isBusy(chat));
          if (!kept.has(sessionId) && !isInUse) {
            chats.delete(threadId);
            current.delete(threadId);
            yield* putAway(sessionId);
          }
        }
      }).pipe(saidOnce("taking old threads of T3 Code out of the chats"));

    /** The quiet ones are chosen once T3's list has been still for a moment. */
    const followQuiet = (link: T3Link) =>
      t3.lists.pipe(
        Stream.debounce(CALM),
        Stream.runForEach((list) =>
          Effect.gen(function* onceCalm() {
            const threads = yield* wanted(list);
            // The last used one last, so it stands on top of iii's list.
            yield* lookAt(threads.toReversed(), link);
            yield* tidy(threads);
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
          yield* Effect.all([followWork(link), followQuiet(link)], {
            concurrency: "unbounded",
            discard: true,
          });
        })
      )
      .pipe(Effect.forkScoped);

    const scope = yield* Effect.scope;
    const context = yield* Effect.context<IIIWorker>();

    const service: ChatsService = {
      // After the answer to the harness, which holds the chat until it has one.
      giveUp: (chat, turnId, why) =>
        endUnbegun(chat, turnId, why).pipe(
          Effect.catchTag("CallFailed", ({ code }) =>
            Effect.logWarning(`a turn's end was not reported: ${code}`)
          ),
          Effect.provide(context),
          Effect.forkIn(scope),
          Effect.asVoid
        ),
      chatOf: (sessionId) => chatFor(threadOf(sessionId)),
      follow,
      forget: (sessionId) =>
        Effect.gen(function* forgets() {
          const fate = yield* fateOf(sessionId);
          // Only one that stood in the list: this worker takes some out itself.
          if (Option.getOrUndefined(fate) !== "shown") {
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
