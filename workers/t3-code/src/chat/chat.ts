// One chat in iii that shows a thread of T3's: what this worker remembers of it, and how it writes
// into it. `sync.ts` keeps it the same as its thread.
import { Clock, Effect } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { cardsGone } from "./allowance.ts";
import { entriesFor, notice } from "./entries.ts";
import type { Entry } from "./entries.ts";
import {
  AGENT,
  entryOf,
  isOwnEntry,
  messageFromChat,
  sessionOf,
} from "./ids.ts";
import { keepFate, keepWritten } from "./record.ts";
import {
  append,
  chatAbout,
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
import { toldIn } from "./told.ts";
import type { Told } from "./told.ts";

/** A turn the harness runs for this chat. */
export interface Turn {
  /** The message it began with, when a person wrote it in the console. */
  readonly entryId?: string;
  readonly id: string;
  /** The run it stands for, once that is known. */
  runId?: string;
}

/** A person's Stop, until T3 has it. */
export interface Stop {
  /** When it was pressed, in epoch milliseconds: what somebody starts later is not its concern. */
  readonly at: number;
  /** The message of the stopped turn, until T3 shows the run it is in. */
  entryId?: string | undefined;
  /** T3 was not read when it was pressed, so its times say which runs are meant. */
  readonly isBlind: boolean;
  /** Messages T3 holds since then: a person sends them on, and then they are no longer meant. */
  readonly left: Set<string>;
  /** The runs it is about: open when it was pressed, with that message, or going on with one. */
  readonly runs: Set<string>;
  /** What T3 was asked already, and answered: a run, or a run with its status. */
  readonly settled: Set<string>;
  readonly turnId: string;
  /** Until when T3 may still go on by itself with a run that ended without this Stop. */
  until?: number | undefined;
}

/** What this worker remembers of a chat while it runs. Everything here can be read again. */
export interface Chat {
  /** The run each turn this worker asks for is about, by the entry the turn begins with. */
  readonly asked: Map<string, string>;
  /** The thread whose agent began this one, when the line of them goes back to iii (`line.ts`). */
  beganBy?: string | undefined;
  deleted: boolean;
  /** Each part of the thread as it was last written: the same one is not looked at again. */
  drawn: WeakSet<Item>;
  /** iii was away: what the chat shows is to be read again. */
  isOld: boolean;
  /** Something about it changed in iii: it is to be looked at once more. */
  isStale: boolean;
  /** Tells the one who follows the chat that it is stale. */
  nudge?: (() => void) | undefined;
  /** The turn of each card that waits for an answer in iii; undefined until that was read. */
  open?: Map<string, string> | undefined;
  /** How many runs the thread had when `beganBy` was last looked for. */
  runsAsked?: number;
  readonly sessionId: string;
  /** Cards that are settled, or that the harness did not take. */
  readonly settled: Set<string>;
  /** What the chat shows, by entry id; undefined until it was read. */
  shown?: Map<string, string> | undefined;
  stop?: Stop | undefined;
  /** When a person last stopped the agent here, in epoch milliseconds. */
  stoppedAt?: number;
  readonly threadId: string;
  /** The model a message from iii last changed the thread to. */
  changedTo?: string;
  /** The title and model of T3's this chat was last given. */
  told?: Told;
  turn?: Turn | undefined;
  view?: ThreadView | undefined;
  /** What T3's list says the thread waits for a person to answer. */
  waitsFor?: string | undefined;
  /** How much was written into it, in characters. */
  written: number;
}

export const newChat = (threadId: string): Chat => ({
  asked: new Map(),
  deleted: false,
  drawn: new WeakSet(),
  isOld: false,
  isStale: false,
  sessionId: sessionOf(threadId),
  settled: new Set(),
  threadId,
  written: 0,
});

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

/** The harness runs this turn for the chat now, or none. It may have taken cards back meanwhile. */
export const takeUp = (chat: Chat, turn: Turn | undefined) => {
  if (chat.turn?.id !== turn?.id) {
    chat.open = undefined;
  }
  chat.turn = turn;
};

/** The most this worker writes into one chat, in characters, each new state of a message counted. */
const MOST = 50_000_000;
/** What an entry costs beside its words. */
const ENTRY = 500;
export const costOf = (now: string) => now.length + ENTRY;

/** How often what was written is noted, in characters: a restart forgets at most this much. */
const NOTED = 1_000_000;

/** Counts what is about to be written into the chat. */
export const spend = (chat: Chat, cost: number): Work<void> =>
  Effect.gen(function* spending() {
    const before = Math.floor(chat.written / NOTED);
    chat.written += cost;
    if (Math.floor(chat.written / NOTED) > before) {
      yield* keepWritten(chat.sessionId, chat.written);
    }
  });

/**
 * Writes a line about the chat itself, whether or not the chat was read or is full: for what a
 * person did there. What T3 brings about goes through `remark`.
 */
export const say = (chat: Chat, id: string, words: string): Work<void> =>
  Effect.gen(function* saying() {
    yield* spend(chat, costOf(words));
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

/** From this length on, a message that is still being written is shown in steps of a twentieth. */
const LONG = 4000;
const STEP = 1.05;

const isSmallStep = (before: string | undefined, now: string) =>
  before !== undefined &&
  now.length > LONG &&
  now.length > before.length &&
  now.length < before.length * STEP;

/** Nothing more goes into the chat; it says so once. */
export const isFull = (chat: Chat): Work<boolean> =>
  Effect.gen(function* asking() {
    if (chat.written < MOST) {
      return false;
    }
    const full = entryOf(chat.threadId, "full");
    if (chat.shown?.has(full) === false) {
      yield* say(
        chat,
        full,
        "This thread is too long to be shown here any further. Go on with it in T3 Code."
      );
    }
    return true;
  });

/** Writes a line about the chat because of something T3 said: once, and not into a full chat. */
export const remark = (chat: Chat, id: string, words: string): Work<void> =>
  Effect.gen(function* remarking() {
    if (chat.shown?.has(id) !== true && !(yield* isFull(chat))) {
      yield* say(chat, id, words);
    }
  });

export const write = (chat: Chat, { id, inChat, message }: Entry): Work<void> =>
  Effect.gen(function* writing() {
    const { shown } = chat;
    const now = looks(message);
    const before = shown?.get(id);
    if (
      shown === undefined ||
      before === now ||
      (inChat !== undefined && shown.has(inChat)) ||
      (message.streaming === true && isSmallStep(before, now))
    ) {
      return;
    }
    if (yield* isFull(chat)) {
      return;
    }
    yield* spend(chat, costOf(now));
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

/** Whether there is anything left to follow: a run at work, or a turn without its end. */
export const isBusy = ({ deleted, stop, turn, view }: Chat) =>
  (!deleted && turn !== undefined) ||
  // A deleted chat has no more to show, but its Stop still has to arrive.
  ((!deleted || stop !== undefined) &&
    [...(view?.runs.values() ?? [])].some(
      (run) => !isOver(run) && !isHeld(run)
    ));

/** The chats of this worker that stand in iii's list, and whether iii shows them at work. */
export const chatsListed: Work<
  readonly { readonly isWorking: boolean; readonly sessionId: string }[]
> = Effect.gen(function* listing() {
  const found: { isWorking: boolean; sessionId: string }[] = [];
  let cursor: string | undefined;
  do {
    const page: typeof listChats.output.Type = yield* call(listChats, {
      harnesses: [AGENT],
      limit: PAGE,
      ...(cursor === undefined ? undefined : { cursor }),
    });
    for (const { session_id: sessionId, status } of page.sessions) {
      found.push({ isWorking: status === "working", sessionId });
    }
    cursor = page.next_cursor;
  } while (cursor !== undefined);
  return found;
});

/** Whether a person has made this copy their own: named it, or written in it, sent or not. */
export const isTheirs = (sessionId: string): Work<boolean> =>
  Effect.gen(function* looking() {
    const about = yield* call(chatAbout, { session_id: sessionId });
    if (about === null) {
      return false;
    }
    const { draft, draft_attachments: files, metadata, title } = about.meta;
    const { title: told } = toldIn(metadata);
    if (
      (draft ?? "") !== "" ||
      (files ?? []).length > 0 ||
      (told !== undefined && told !== title)
    ) {
      return true;
    }
    const entries = yield* entriesIn(sessionId);
    return entries.some(
      ({ entry_id: id, message }) => message?.role === "user" && !isOwnEntry(id)
    );
  });

/** Takes a copy out of iii's list. The thread stays in T3, and the copy can be made again. */
export const putAway = (sessionId: string): Work<void> =>
  keepFate(sessionId, "away").pipe(
    Effect.andThen(call(deleteChat, { session_id: sessionId })),
    // What stood in it is gone, so the next copy starts from nothing.
    Effect.andThen(keepWritten(sessionId, 0)),
    Effect.andThen(cardsGone(sessionId)),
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
