// All chats that show a thread of T3's. A chat is followed while something happens in its thread;
// a quiet one is brought up to date once and then left alone until T3 says that it changed.
import {
  Clock,
  Context,
  Effect,
  FiberMap,
  Layer,
  Queue,
  Schedule,
  Semaphore,
  Stream,
} from "effect";
import { reconnects, saidOnce, sayOnChange } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { MOST_CHATS } from "../limits.ts";
import { settings } from "../settings.ts";
import type { T3Refused } from "../t3/failures.ts";
import { BROKE } from "../t3/link.ts";
import type { T3Link } from "../t3/link.ts";
import type { T3List } from "../t3/list.ts";
import { T3 } from "../t3/t3.ts";
import type { Thread } from "../t3/wire.ts";
import { cardsGone } from "./allowance.ts";
import {
  chatsListed,
  endUnbegun,
  isBusy,
  isTheirs,
  newChat,
  putAway,
} from "./chat.ts";
import type { Chat } from "./chat.ts";
import { isCopy, sessionOf, threadOf } from "./ids.ts";
import { findParent, sayParent } from "./line.ts";
import { fateOf, isThere, keepFate } from "./record.ts";
import { threadsToShow } from "./shown.ts";
import { endGone, sync } from "./sync.ts";
import { applyChange } from "./thread.ts";
import type { ThreadView } from "./thread.ts";
import { sayWaiting } from "./waiting.ts";
import type { Waiting } from "./waiting.ts";

export interface ChatsService {
  /** The chat of this session, whether or not anything is known about it yet. */
  readonly chatOf: (sessionId: string) => Chat;
  /** The chat of this session, when it shows a thread of T3's that was looked at. */
  readonly known: (sessionId: string) => Chat | undefined;
  /** Follows the thread until nothing happens in it any more. */
  readonly follow: (chat: Chat, link: T3Link) => Effect.Effect<void>;
  /** Ends a turn that could not begin, with a sentence for the person. */
  readonly giveUp: (
    chat: Chat,
    turnId: string,
    why: string
  ) => Effect.Effect<void>;
  /** Looks at the chat once more: something about it changed in iii. Nothing while T3 is away. */
  readonly lookAgain: (chat: Chat) => Effect.Effect<void>;
  /** A person deleted this chat: it is never made again. */
  readonly forget: (sessionId: string) => Effect.Effect<void, never, IIIWorker>;
}

export class Chats extends Context.Service<Chats, ChatsService>()(
  "t3-code/Chats"
) {}

/** How long T3's list has to be still before quiet threads are looked at. */
const CALM = "1 second";

/** How often a chat is written at most while the agent writes, as iii's harness writes its own. */
const PACE = "150 millis";

/** How soon a chat is tried again that could not be written. */
const AGAIN = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("15 seconds"),
]);

/** How often T3's list is looked through for what waits unseen (`waiting.ts`). */
const LOOK = "2 seconds";

/** What the log calls it. */
const writing = ({ threadId }: Chat) =>
  `writing the chat of thread ${threadId}`;

const isPassing = ({ _tag }: { readonly _tag: string }) => _tag !== "T3Away";

/** How often the end of a turn that never began is reported before iii is left to end it. */
const TRIES = 8;

/** Threads read at once when many are new. */
const AT_ONCE = 4;

const stateOf = (thread: Thread) =>
  `${thread.updatedAt} ${thread.status} ${thread.pendingRuntimeRequest?.id} ${thread.title}`;

/** The threads to show now, by the settings as they are now. */
const wanted = (list: T3List) =>
  Effect.gen(function* choosing() {
    const now = yield* Clock.currentTimeMillis;
    return threadsToShow(list, yield* settings.get, now);
  });

const sayRoom = (isRoomy: boolean) =>
  sayOnChange(
    "showing every thread of T3 Code",
    isRoomy ? undefined : `${MOST_CHATS} are shown, and no more at once`
  );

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
        const nudges = yield* Queue.sliding<true>(1);
        chat.nudge = () => {
          Queue.offerUnsafe(nudges, true);
        };
        const changes = link.thread(chat.threadId).pipe(
          Stream.map((sent) => {
            const before = view;
            view = applyChange(view, sent);
            return view === before ? undefined : view;
          })
        );
        const again = Stream.fromQueue(nudges).pipe(Stream.map(() => view));
        yield* changes.pipe(
          Stream.merge(again, { haltStrategy: "left" }),
          Stream.filter((next) => next !== undefined),
          // While one is written, only the newest of the next ones counts.
          Stream.buffer({ capacity: 1, strategy: "sliding" }),
          Stream.mapEffect((next) =>
            t3.list.pipe(
              Effect.flatMap((list) => {
                const row = list.threads.get(chat.threadId);
                chat.waitsFor = row?.pendingRuntimeRequest?.id;
                return findParent(chat, next, list).pipe(
                  Effect.andThen(sync(chat, next, link)),
                  Effect.andThen(sayParent(chat, list))
                );
              }),
              Effect.map(() => !isBusy(chat)),
              Effect.tap((isDone) =>
                isDone ? Effect.void : Effect.sleep(PACE)
              )
            )
          ),
          Stream.takeUntil((isDone) => isDone),
          Stream.runDrain
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            chat.nudge = undefined;
          })
        ),
        Effect.tap(() => sayOnChange(writing(chat), undefined)),
        Effect.tapErrorTag("CallFailed", ({ code, functionId }) =>
          // Its message may hold words of the chat.
          sayOnChange(writing(chat), `${functionId} ${code}`)
        ),
        // iii was away for a moment: read what the chat shows again and go on from there.
        Effect.onError(() =>
          Effect.sync(() => {
            chat.isOld = true;
            current.delete(chat.threadId);
          })
        )
      );

    /** T3 does not give the thread: it is deleted there, or T3 broke on it for a moment. */
    const refusedBy = (chat: Chat, refused: T3Refused) =>
      Effect.gen(function* isRefused() {
        const list = yield* t3.list;
        if (refused.refusal === BROKE || list.threads.has(chat.threadId)) {
          return yield* refused;
        }
        yield* endGone(chat);
      });

    /**
     * Follows one thread, once at a time. What T3's list said meanwhile may have come just as the
     * thread fell quiet, so then it is looked at once more.
     */
    const start = (chat: Chat, link: T3Link, isQuiet: boolean) => {
      const work = keepUp(chat, link).pipe(
        Effect.catchTag("T3Refused", (refused) => refusedBy(chat, refused))
      );
      const whole = Effect.gen(function* untilQuiet() {
        let said: string | undefined;
        do {
          said = current.get(chat.threadId);
          chat.isStale = false;
          yield* isQuiet ? reading.withPermits(1)(work) : work;
        } while (
          isBusy(chat) ||
          (!chat.deleted &&
            (chat.isStale || current.get(chat.threadId) !== said))
        );
      });
      const lasting = whole.pipe(
        // iii was away or T3 broke on the thread for a moment: nothing in T3 may change to bring the
        // chat up to date later.
        Effect.retry({ schedule: AGAIN, while: isPassing }),
        // Swallowed on purpose: T3 is away, and the next connection reads the thread anew.
        Effect.ignore
      );
      run(chat.threadId, lasting, { onlyIfMissing: true });
    };

    const follow = (chat: Chat, link: T3Link) =>
      Effect.sync(() => {
        start(chat, link, false);
        chat.nudge?.();
      });

    const lookAgain = (chat: Chat) =>
      t3.state.pipe(
        Effect.flatMap((now) => {
          chat.isStale = true;
          return now._tag === "Connected"
            ? follow(chat, now.link)
            : Effect.void;
        })
      );

    /** Copies a person has made their own: they are not asked about again. */
    const theirs = new Set<string>();

    const isInUse = (threadId: string) => {
      const chat = chats.get(threadId);
      return (
        FiberMap.hasUnsafe(followed, threadId) ||
        (chat !== undefined && isBusy(chat))
      );
    };

    /**
     * Chats held only because T3 named them: not those a person began in iii, deleted, or made
     * their own and left alone since.
     */
    const fromT3 = () =>
      [...chats.values()].filter(
        ({ deleted, sessionId, shown, threadId }) =>
          !deleted &&
          (isCopy(sessionId) || shown === undefined) &&
          (!theirs.has(sessionId) || isInUse(threadId))
      ).length;

    /** Follows the threads that changed; false when there is no room for one of them. */
    const lookAt = (threads: readonly Thread[], link: T3Link) =>
      Effect.sync(() => {
        let isRoomy = true;
        for (const thread of threads) {
          const said = stateOf(thread);
          if (!chats.has(thread.id) && fromT3() >= MOST_CHATS) {
            isRoomy = false;
          } else if (current.get(thread.id) !== said) {
            current.set(thread.id, said);
            start(chatFor(thread.id), link, thread.activeRunId === null);
          }
        }
        return isRoomy;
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
            ),
            Effect.flatMap((isRoomy) =>
              // Whether there is room again is said once the list is calm.
              isRoomy ? Effect.void : sayRoom(false)
            )
          )
        )
      );

    /**
     * Ends what iii still shows at work, or with an open card, though T3's list no longer has its thread, as after a
     * restart: T3 says of each whether it is archived or gone.
     */
    const lookedAt = new WeakSet<object>();
    const followLeft = (list: T3List, link: T3Link) =>
      Effect.gen(function* following() {
        for (const { isWorking, sessionId } of yield* chatsListed) {
          const threadId = threadOf(sessionId);
          if (list.threads.has(threadId) || isInUse(threadId)) {
            continue;
          }
          const cards = chats.get(threadId)?.open ?? new Map();
          // Once for these cards: T3 may still have the thread, archived, and wait there.
          if (isWorking || (cards.size > 0 && !lookedAt.has(cards))) {
            lookedAt.add(cards);
            start(chatFor(threadId), link, true);
          }
        }
      }).pipe(saidOnce("looking after the chats of threads T3 Code left out"));

    /**
     * Takes the copies out of iii's list whose threads are not among the latest any more. One a
     * person has made their own stays.
     */
    const tidy = (threads: readonly Thread[]) =>
      Effect.gen(function* tidying() {
        for (const [id, { shown, stop }] of chats) {
          if (shown === undefined && stop === undefined && !isInUse(id)) {
            chats.delete(id);
            current.delete(id);
          }
        }
        const kept = new Set(threads.map(({ id }) => sessionOf(id)));
        for (const { sessionId } of yield* chatsListed) {
          const threadId = threadOf(sessionId);
          if (
            !isCopy(sessionId) ||
            kept.has(sessionId) ||
            theirs.has(sessionId) ||
            isInUse(threadId)
          ) {
            continue;
          }
          if ((yield* fateOf(sessionId)) === "kept") {
            theirs.add(sessionId);
          } else if (yield* isTheirs(sessionId)) {
            theirs.add(sessionId);
            yield* keepFate(sessionId, "kept");
          } else if (!isInUse(threadId)) {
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
            // What left the list may have made room.
            yield* sayRoom(yield* lookAt(threads.toReversed(), link));
            yield* followLeft(list, link);
          })
        )
      );

    const watchWaiting = Effect.gen(function* watching() {
      let waiting: Waiting = new Map();
      yield* Effect.gen(function* oneLook() {
        const list = yield* t3.list;
        waiting = yield* sayWaiting(list, (id) => chats.get(id), waiting);
      }).pipe(Effect.delay(LOOK), Effect.forever);
    });

    yield* t3
      .whileConnected((link) =>
        Effect.gen(function* onConnection() {
          // The threads of the last connection are read anew: T3 may have gone on without us.
          yield* FiberMap.clear(followed);
          current.clear();
          for (const chat of chats.values()) {
            if (isBusy(chat) || chat.stop !== undefined) {
              yield* follow(chat, link);
            }
          }
          yield* Effect.all(
            [followWork(link), followQuiet(link), watchWaiting],
            {
              concurrency: "unbounded",
              discard: true,
            }
          );
        })
      )
      .pipe(Effect.forkScoped);

    // While the engine was away the harness may have ended a turn, and nobody could say so.
    yield* reconnects.pipe(
      Stream.runForEach(() =>
        Effect.gen(function* readAll() {
          for (const chat of chats.values()) {
            if (isBusy(chat)) {
              chat.isOld = true;
              yield* lookAgain(chat);
            }
          }
        })
      ),
      Effect.forkScoped
    );

    const scope = yield* Effect.scope;
    const context = yield* Effect.context<IIIWorker>();

    const service: ChatsService = {
      // After the answer to the harness, which holds the chat until it has one.
      giveUp: (chat, turnId, why) =>
        endUnbegun(chat, turnId, why).pipe(
          Effect.retry({ schedule: AGAIN, times: TRIES }),
          Effect.catchTag("CallFailed", ({ code }) =>
            Effect.logWarning(`a turn's end was not reported: ${code}`)
          ),
          Effect.provide(context),
          Effect.forkIn(scope),
          Effect.asVoid
        ),
      chatOf: (sessionId) => chatFor(threadOf(sessionId)),
      follow,
      known: (sessionId) => chats.get(threadOf(sessionId)),
      lookAgain,
      forget: (sessionId) =>
        Effect.gen(function* forgets() {
          const fate = yield* fateOf(sessionId);
          // Only one that stood in the list: this worker takes some out itself.
          if (!isThere(fate)) {
            return;
          }
          chatFor(threadOf(sessionId)).deleted = true;
          yield* keepFate(sessionId, "deleted");
          yield* cardsGone(sessionId);
        }).pipe(
          Effect.catchTag("CallFailed", ({ code }) =>
            Effect.logWarning(`a deleted chat was not written down: ${code}`)
          )
        ),
    };
    return service;
  })
);
