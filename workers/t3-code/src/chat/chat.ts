// One chat in iii that shows a thread of T3's: what this worker remembers of it, and how it writes
// into it. `sync.ts` keeps it the same as its thread.
import { Clock, Effect } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { entriesFor, notice } from "./entries.ts";
import type { Entry } from "./entries.ts";
import {
  AGENT,
  entryOf,
  isCopy,
  isOwnEntry,
  messageFromChat,
  sessionOf,
} from "./ids.ts";
import { keepFate } from "./record.ts";
import {
  append,
  deleteChat,
  listChats,
  messages,
  report,
  update,
} from "./stock.ts";
import type { Message } from "./stock.ts";
import {
  isWaitingBehind,
  isWorking,
  runOfMessage,
  workingRun,
} from "./thread.ts";
import type { Item, Run, ThreadView } from "./thread.ts";

/** A turn the harness runs for this chat. */
export interface Turn {
  /** The message it began with, when a person wrote it in the console. */
  readonly entryId?: string;
  readonly id: string;
  /** The run it stands for, once that is known. */
  runId?: string;
}

/** What a person's Stop still has to reach in T3. */
export interface Stop {
  /** The message of the stopped turn, until T3 shows the run it is in. */
  entryId?: string | undefined;
  /** Written down, so that a restart does not lose it. */
  isKept?: boolean;
  /** The runs that were not over when Stop was pressed; undefined when T3 was not read then. */
  runs?: Set<string> | undefined;
  readonly turnId: string;
}

/** What this worker remembers of a chat while it runs. Everything here can be read again. */
export interface Chat {
  /** The run each turn this worker asks for is about, by the entry the turn begins with. */
  readonly asked: Map<string, string>;
  deleted: boolean;
  /** Each part of the thread as it was last written: the same one is not looked at again. */
  drawn: WeakSet<Item>;
  /** Something about it changed in iii: it is to be looked at once more. */
  isStale: boolean;
  /** Tells the one who follows the chat that it is stale. */
  nudge?: (() => void) | undefined;
  readonly sessionId: string;
  /** Cards that are settled, or that the harness did not take. */
  readonly settled: Set<string>;
  /** What the chat shows, by entry id; undefined until it was read. */
  shown?: Map<string, string> | undefined;
  stop?: Stop | undefined;
  /** When a person last stopped the agent here, in epoch milliseconds. */
  stoppedAt?: number;
  readonly threadId: string;
  /** The title and model of T3's this chat was last given. */
  told?: {
    readonly model: string | undefined;
    readonly title: string | undefined;
  };
  turn?: Turn | undefined;
  view?: ThreadView | undefined;
}

export const newChat = (threadId: string): Chat => ({
  asked: new Map(),
  deleted: false,
  drawn: new WeakSet(),
  isStale: false,
  sessionId: sessionOf(threadId),
  settled: new Set(),
  threadId,
});

/** The chat is read again before anything more is written into it. */
export const readAgain = (chat: Chat) => {
  chat.shown = undefined;
  chat.drawn = new WeakSet();
};

export type Work<A> = Effect.Effect<A, CallFailed, IIIWorker>;

export const looks = ({
  content,
  streaming,
}: Pick<Message, "content" | "streaming">) =>
  JSON.stringify([content, streaming === true]);

export const PAGE = 200;

/** Everything a chat holds now, oldest first. */
export const entriesIn = (sessionId: string) =>
  Effect.gen(function* reading() {
    const found: (typeof messages.output.Type)["messages"][number][] = [];
    let cursor: string | undefined;
    do {
      const page: typeof messages.output.Type = yield* call(messages, {
        include_custom: true,
        limit: PAGE,
        session_id: sessionId,
        ...(cursor === undefined ? undefined : { cursor }),
      });
      found.push(...page.messages);
      cursor = page.next_cursor;
    } while (cursor !== undefined);
    return found;
  });

export const write = (chat: Chat, { id, message }: Entry): Work<void> =>
  Effect.gen(function* writing() {
    const { shown } = chat;
    const now = looks(message);
    const before = shown?.get(id);
    if (shown === undefined || before === now) {
      return;
    }
    if (before === undefined) {
      yield* call(append, {
        entry_id: id,
        message,
        session_id: chat.sessionId,
        ...(chat.turn === undefined
          ? undefined
          : { origin: { turn_id: chat.turn.id } }),
      });
    } else if (message.role === "assistant") {
      yield* call(update, {
        content: message.content,
        entry_id: id,
        session_id: chat.sessionId,
        ...(message.streaming === true
          ? { streaming: true }
          : { stop_reason: "end" }),
      });
    }
    shown.set(id, now);
  });

/** Writes a line about the chat itself, whether or not the chat was read. */
export const remark = (chat: Chat, id: string, words: string): Work<void> =>
  Effect.gen(function* remarking() {
    yield* call(append, {
      entry_id: id,
      message: notice(words, yield* Clock.currentTimeMillis),
      session_id: chat.sessionId,
      ...(chat.turn === undefined
        ? undefined
        : { origin: { turn_id: chat.turn.id } }),
    });
    chat.shown?.set(id, "");
  });

/** The entry of a message written in iii is in the chat, or the harness is about to write it. */
export const hasEntry = ({ shown }: Chat, entryId: string) => {
  if (shown?.has(entryId) === false) {
    shown.set(entryId, "");
  }
};

/** Shows these parts of the thread, each as it is now. */
export const show = (chat: Chat, view: ThreadView, items: readonly Item[]) =>
  Effect.forEach(
    items.filter((item) => !chat.drawn.has(item)),
    (item) =>
      Effect.forEach(
        entriesFor(item, view.runs.get(item.runId ?? "")?.modelSelection),
        (entry) => write(chat, entry),
        { discard: true }
      ).pipe(Effect.tap(() => Effect.sync(() => chat.drawn.add(item)))),
    { discard: true }
  );

export const isOver = (run: Run) => !isWorking(run) && !isWaitingBehind(run);

/** The run the turn stands for, found by the message it began with. */
export const runOfTurn = (view: ThreadView, turn: Turn) => {
  if (turn.runId === undefined) {
    const run =
      turn.entryId === undefined
        ? workingRun(view)
        : runOfMessage(view, messageFromChat(turn.entryId));
    if (run !== undefined) {
      turn.runId = run.id;
    }
    return run;
  }
  return view.runs.get(turn.runId);
};

/** Whether a message waits in T3 until a person there sends it on. */
export const isHeld = (run: Run) =>
  isWaitingBehind(run) && run.queueHeld === true;

/** Whether there is anything left to follow: a run at work, a turn without its end, or a Stop. */
export const isBusy = ({ deleted, stop, turn, view }: Chat) =>
  stop !== undefined ||
  (!deleted &&
    (turn !== undefined ||
      [...(view?.runs.values() ?? [])].some(
        (run) => !isOver(run) && !isHeld(run)
      )));

/** The copies of T3's threads that stand in iii's list. */
export const copiesShown: Work<readonly string[]> = Effect.gen(
  function* listing() {
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const page: typeof listChats.output.Type = yield* call(listChats, {
        harnesses: [AGENT],
        limit: PAGE,
        ...(cursor === undefined ? undefined : { cursor }),
      });
      for (const { session_id: id } of page.sessions) {
        if (isCopy(id)) {
          found.push(id);
        }
      }
      cursor = page.next_cursor;
    } while (cursor !== undefined);
    return found;
  }
);

/** The messages a person wrote in this chat in iii, by entry. */
export const writtenIn = (sessionId: string) =>
  entriesIn(sessionId).pipe(
    Effect.map((entries) =>
      entries.flatMap(({ entry_id: id, message }) =>
        message?.role === "user" && !isOwnEntry(id) ? [id] : []
      )
    )
  );

/** Takes a copy out of iii's list. The thread stays in T3, and the copy can be made again. */
export const putAway = (sessionId: string): Work<void> =>
  keepFate(sessionId, "away").pipe(
    Effect.andThen(call(deleteChat, { session_id: sessionId })),
    Effect.asVoid
  );

/** Says why a turn did not begin and ends it: the harness shows it as stopped, not as working. */
export const endUnbegun = (
  { sessionId }: Chat,
  turnId: string,
  why: string
): Work<void> =>
  Effect.gen(function* endsUnbegun() {
    yield* call(append, {
      entry_id: entryOf(turnId, "not-begun"),
      message: notice(why, yield* Clock.currentTimeMillis),
      origin: { turn_id: turnId },
      session_id: sessionId,
    });
    yield* call(report, {
      kind: "completed",
      reason: why,
      session_id: sessionId,
      status: "failed",
      turn_id: turnId,
    });
  });
