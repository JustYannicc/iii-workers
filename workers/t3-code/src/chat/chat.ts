// One chat in iii kept the same as its thread in T3. `sync` compares what the thread says with
// what the chat shows and writes the difference, so it can run again at any time, after a
// reconnect or a restart too, and writes nothing twice.
//
// iii shows a chat as working only while the harness has a turn for it. So every run of T3 gets a
// turn: the one a person began in the console, or one this worker asks for.
import { Clock, Effect, Option } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { idFor } from "../ids.ts";
import type { T3Link } from "../t3/link.ts";
import { cardFor, isAsking, isOpen } from "./cards.ts";
import { cardEntries, entriesFor, notice } from "./entries.ts";
import type { Entry } from "./entries.ts";
import {
  AGENT,
  cardOf,
  entryFromChat,
  entryOf,
  entryOfKey,
  goingOnKey,
  isCopy,
  messageFromChat,
  messageKey,
  sessionOf,
} from "./ids.ts";
import { fateOf, keepFate } from "./record.ts";
import {
  append,
  deleteChat,
  ensureChat,
  listChats,
  messages,
  openCard,
  report,
  send,
  setMeta,
  turnStatus,
  update,
  withdrawCard,
} from "./stock.ts";
import type { Message } from "./stock.ts";
import {
  inOrder,
  isWaitingBehind,
  isWorking,
  runOfMessage,
  workingRun,
} from "./thread.ts";
import type { Item, Run, ThreadView } from "./thread.ts";

/** A turn the harness runs for this chat. */
interface Turn {
  /** The message it began with, when a person wrote it in the console. */
  readonly entryId?: string;
  readonly id: string;
  /** The run it stands for, once that is known. */
  runId?: string;
}

/** What this worker remembers of a chat while it runs. Everything here can be read again. */
export interface Chat {
  /** The run each turn this worker asks for is about, by the entry the turn begins with. */
  readonly asked: Map<string, string>;
  /** Questions that have a card, by T3's request id. */
  readonly cards: Map<string, string>;
  deleted: boolean;
  readonly sessionId: string;
  /** What the chat shows, by entry id; undefined until it was read. */
  shown?: Map<string, string> | undefined;
  readonly threadId: string;
  /** When a person last stopped the agent here, in epoch milliseconds. */
  stoppedAt?: number;
  title?: string | undefined;
  turn?: Turn | undefined;
  view?: ThreadView | undefined;
}

export const newChat = (threadId: string): Chat => ({
  asked: new Map(),
  cards: new Map(),
  deleted: false,
  sessionId: sessionOf(threadId),
  threadId,
});

type Work<A> = Effect.Effect<A, CallFailed, IIIWorker>;

const looks = ({
  content,
  streaming,
}: Pick<Message, "content" | "streaming">) =>
  JSON.stringify([content, streaming === true]);

const PAGE = 200;

/** Reads what the chat shows already: this worker may have started anew. */
const readShown = (chat: Chat): Work<Map<string, string>> =>
  Effect.gen(function* reading() {
    const shown = new Map<string, string>();
    let cursor: string | undefined;
    do {
      const page: typeof messages.output.Type = yield* call(messages, {
        include_custom: true,
        limit: PAGE,
        session_id: chat.sessionId,
        ...(cursor === undefined ? undefined : { cursor }),
      });
      for (const { entry_id: id, message } of page.messages) {
        shown.set(id, message === undefined ? "" : looks(message));
      }
      cursor = page.next_cursor;
    } while (cursor !== undefined);
    return shown;
  });

/** The chat is there and read; false for one a person deleted, which stays away for good. */
const prepare = (chat: Chat, view: ThreadView): Work<boolean> =>
  Effect.gen(function* preparing() {
    if (chat.deleted) {
      return false;
    }
    if (chat.shown === undefined) {
      const fate = Option.getOrUndefined(yield* fateOf(chat.sessionId));
      if (fate === "deleted") {
        chat.deleted = true;
        return false;
      }
      const { created, meta } = yield* call(ensureChat, {
        harness: AGENT,
        metadata: { agent: AGENT, t3_thread: chat.threadId },
        session_id: chat.sessionId,
        title: view.title,
      });
      if (created && fate === "shown") {
        // It was there before, so a person deleted it while this worker was away.
        chat.deleted = true;
        yield* keepFate(chat.sessionId, "deleted");
        yield* call(deleteChat, { session_id: chat.sessionId });
        return false;
      }
      yield* keepFate(chat.sessionId, "shown");
      // As it is there: setting it again would put the chat on top of the list.
      chat.title = meta.title;
      chat.shown = created ? new Map() : yield* readShown(chat);
      const last = yield* call(turnStatus, { session_id: chat.sessionId });
      if (last?.status === "running" && last.turn_id !== null) {
        chat.turn ??= { id: last.turn_id };
      }
    }
    if (chat.title !== view.title) {
      yield* call(setMeta, { session_id: chat.sessionId, title: view.title });
      chat.title = view.title;
    }
    return true;
  });

const write = (chat: Chat, { id, message }: Entry): Work<void> =>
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

/** Shows these items, the messages written in iii left out: the chat has them. */
const show = (chat: Chat, items: readonly Item[]) =>
  Effect.forEach(items.flatMap(entriesFor), (entry) => write(chat, entry), {
    discard: true,
  });

/** What a run began with, as iii should show it; undefined when iii has it already. */
const opening = (chat: Chat, view: ThreadView, run: Run) => {
  const item = inOrder(view).find(
    (one) => one.type === "user_message" && one.messageId === run.userMessageId
  );
  if (item === undefined || entryFromChat(run.userMessageId) !== undefined) {
    return;
  }
  const [entry] = entriesFor(item);
  return entry === undefined || chat.shown?.has(entry.id) === true
    ? undefined
    : entry;
};

/**
 * Asks the harness for a turn for a run nobody began in the console. The harness hands it to this
 * worker during the call (`takeTurn`).
 */
const openTurn = (chat: Chat, view: ThreadView, run: Run): Work<void> =>
  Effect.gen(function* opensTurn() {
    const ask = (key: string, message: Message) => {
      chat.asked.set(entryOfKey(key), run.id);
      return call(send, {
        harness: AGENT,
        idempotency_key: key,
        message,
        session_id: chat.sessionId,
      });
    };
    const first = opening(chat, view, run);
    let last = "";
    if (first !== undefined) {
      const sent = yield* ask(messageKey(run.userMessageId), first.message);
      chat.shown?.set(first.id, looks(first.message));
      last = sent.turn_id;
    }
    if (chat.turn === undefined) {
      // iii has the message: from before a break, or because it was written there.
      const status = yield* call(turnStatus, { session_id: chat.sessionId });
      yield* ask(
        goingOnKey(run.id, status?.turn_id ?? last),
        notice("The agent goes on in T3 Code.", yield* Clock.currentTimeMillis)
      );
    }
  });

const ENDS = new Map([
  ["cancelled", "cancelled"],
  ["completed", "completed"],
  ["interrupted", "cancelled"],
  ["rolled_back", "cancelled"],
] as const);

const endOf = (status: string) => {
  for (const [ended, as] of ENDS) {
    if (ended === status) {
      return as;
    }
  }
  return "failed";
};

/** Tells the harness that the turn's run is over. */
const endTurn = (chat: Chat, turn: Turn, run: Run | undefined): Work<void> =>
  Effect.gen(function* ending() {
    const status = run === undefined ? "completed" : endOf(run.status);
    if (chat.turn === turn) {
      chat.turn = undefined;
    }
    yield* call(report, {
      kind: "completed",
      session_id: chat.sessionId,
      status,
      turn_id: turn.id,
      ...(status === "failed"
        ? { reason: "The agent's run failed in T3 Code." }
        : undefined),
    });
  });

/** Shows T3's question as a card, or says that only T3 can show it. */
const showCard = (
  chat: Chat,
  turn: Turn,
  item: Parameters<typeof cardFor>[0],
  id: string
): Work<void> =>
  Effect.gen(function* showing() {
    const now = yield* Clock.currentTimeMillis;
    const questions = cardFor(item);
    if (questions === undefined) {
      yield* write(chat, {
        id: entryOf(item.id),
        message: notice(
          "The agent asks something that can only be answered in T3 Code.",
          now
        ),
      });
      return;
    }
    const card = yield* call(openCard, {
      question_id: id,
      request: { questions },
      session_id: chat.sessionId,
      turn_id: turn.id,
    });
    yield* Effect.forEach(
      cardEntries({ card, id, questions, turnId: turn.id }, now),
      (entry) => write(chat, entry),
      { discard: true }
    );
  });

/** The harness refused: the turn is over, or the card was answered this very moment. */
const isSettled = ({ code }: CallFailed) => code === "invocation_failed";

/** Opens a card for what T3 asks, and takes back the ones answered there. */
const keepCards = (chat: Chat, view: ThreadView): Work<void> =>
  Effect.gen(function* keeping() {
    for (const item of view.items.values()) {
      if (!isAsking(item)) {
        continue;
      }
      const card = chat.cards.get(item.requestId);
      const { turn } = chat;
      if (isOpen(item) && card === undefined && turn !== undefined) {
        const id = cardOf(`${turn.id}:${item.requestId}`);
        chat.cards.set(item.requestId, id);
        yield* showCard(chat, turn, item, id).pipe(
          Effect.catchIf(isSettled, () => Effect.void)
        );
      }
      if (!isOpen(item) && card !== undefined) {
        chat.cards.delete(item.requestId);
        yield* call(withdrawCard, {
          question_id: card,
          reason: "answered_in_terminal",
          session_id: chat.sessionId,
        }).pipe(Effect.catchIf(isSettled, () => Effect.void));
      }
    }
  });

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

const isOver = (run: Run) => !isWorking(run) && !isWaitingBehind(run);

/** Brings the chat to what `view` says. */
export const sync = (chat: Chat, view: ThreadView): Work<void> =>
  Effect.gen(function* syncing() {
    chat.view = view;
    if (!(yield* prepare(chat, view))) {
      return;
    }
    const items = inOrder(view);
    const queued = [...view.runs.values()].filter(isWaitingBehind);
    const waiting = new Set(queued.map(({ id }) => id));
    const working = workingRun(view);
    const ofRun = (runId: string | undefined) =>
      items.filter((item) => item.runId !== null && item.runId === runId);
    // What is over comes first, so the chat reads in T3's order. A message that still waits
    // behind a run is shown when its own run begins.
    yield* show(
      chat,
      items.filter(
        ({ runId }) =>
          runId === null || (runId !== working?.id && !waiting.has(runId))
      )
    );
    const { turn } = chat;
    if (turn !== undefined) {
      const run = runOfTurn(view, turn);
      const isLost = run === undefined && turn.entryId === undefined;
      if (isLost || (run !== undefined && isOver(run))) {
        yield* endTurn(chat, turn, run);
      }
    }
    if (working === undefined) {
      yield* keepCards(chat, view);
      return;
    }
    if (chat.turn === undefined) {
      yield* openTurn(chat, view, working);
    }
    yield* show(chat, ofRun(working.id));
    yield* keepCards(chat, view);
  });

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

/** Said about a message that still waited when a person stopped the agent. */
export const NOT_SENT =
  "Your message was not sent, because you stopped the agent. Send it again if you still want it.";

/** Whether there is anything left to follow: a run at work, or a turn without its end. */
export const isBusy = (chat: Chat) =>
  chat.turn !== undefined ||
  (chat.view !== undefined &&
    [...chat.view.runs.values()].some(
      (run) =>
        isWorking(run) || (isWaitingBehind(run) && run.queueHeld !== true)
    ));

/**
 * Stops the run and takes back what iii sent that still waits behind it: after a stop nothing
 * goes on by itself. Each stays in the chat, marked as not sent.
 */
export const stopRun = (chat: Chat, link: T3Link, turnId: string) =>
  Effect.gen(function* stopping() {
    const { threadId, turn, view } = chat;
    chat.stoppedAt = yield* Clock.currentTimeMillis;
    if (view === undefined || turn?.id !== turnId) {
      return false;
    }
    const run = runOfTurn(view, turn);
    if (run !== undefined && isWorking(run)) {
      yield* link.dispatch({
        commandId: idFor("stop", turnId),
        holdQueue: true,
        runId: run.id,
        threadId,
        type: "run.interrupt",
      });
    }
    const behind = [...view.runs.values()].filter(
      (one) =>
        isWaitingBehind(one) && entryFromChat(one.userMessageId) !== undefined
    );
    for (const one of behind) {
      yield* link.dispatch({
        commandId: idFor("take-back", one.id),
        runId: one.id,
        threadId,
        type: "queued-run.cancel",
      });
      yield* write(chat, {
        id: entryOf(one.id, "not-sent"),
        message: notice(NOT_SENT, yield* Clock.currentTimeMillis),
      });
    }
    return true;
  });
