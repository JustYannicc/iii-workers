// `sync` compares what a thread says with what its chat shows and writes the difference, so it can
// run again at any time, after a reconnect or a restart too, and writes nothing twice.
//
// iii shows a chat as working only while the harness has a turn for it. So every run of T3 gets a
// turn: the one a person began in the console, or one this worker asks for.
import { Clock, Effect } from "effect";
import { call, sayOnChange } from "iii-effect";

import type { T3Link } from "../t3/link.ts";
import { closeCards, closeLeft, openCards, sayAsked } from "./asking.ts";
import {
  costOf,
  hasEntry,
  isFull,
  isHeld,
  isOver,
  looks,
  remark,
  runOfTurn,
  show,
  spend,
  takeUp,
} from "./chat.ts";
import type { Chat, Turn, Work } from "./chat.ts";
import { entriesFor, notice } from "./entries.ts";
import { AGENT, entryOf, entryOfKey, goingOnKey, messageKey } from "./ids.ts";
import { isOurs } from "./ours.ts";
import { prepare, readTurn } from "./prepare.ts";
import { dropStop } from "./record.ts";
import { report, send, turnStatus } from "./stock.ts";
import type { Message } from "./stock.ts";
import { applyStop } from "./stop.ts";
import { inOrder, isWaitingBehind, workingRun } from "./thread.ts";
import type { Run, ThreadView } from "./thread.ts";

const COMMAND = /^\s*\/compact\b/u;

/** iii's harness takes this one command for its own and refuses it: T3 has done it already. */
const sendable = (message: Message) => {
  const [words] = message.content;
  return message.role === "user" && COMMAND.test(words?.text ?? "")
    ? notice(`T3 Code: ${words?.text ?? ""}`, message.timestamp)
    : message;
};

/**
 * Asks the harness for a turn for a run nobody began in the console. The harness hands it to this
 * worker during the call (`takeTurn`).
 */
const openTurn = (chat: Chat, view: ThreadView, run: Run): Work<void> =>
  Effect.gen(function* opensTurn() {
    if (yield* isFull(chat)) {
      return;
    }
    const ask = (key: string, message: Message) =>
      Effect.gen(function* asking() {
        chat.asked.set(entryOfKey(key), run.id);
        yield* spend(chat, costOf(looks(message)));
        return yield* call(send, {
          harness: AGENT,
          idempotency_key: key,
          message,
          session_id: chat.sessionId,
        });
      });
    const began = inOrder(view).filter(
      (item) =>
        item.type === "user_message" && item.messageId === run.userMessageId
    );
    const [first] = began.flatMap((item) => entriesFor(item));
    let last = "";
    if (first !== undefined && chat.shown?.has(first.id) !== true) {
      if (first.inChat === undefined) {
        // The message itself opens the turn.
        const sent = yield* ask(
          messageKey(run.userMessageId),
          sendable(first.message)
        );
        chat.shown?.set(first.id, looks(first.message));
        last = sent.turn_id;
      } else {
        // Written in iii, in a copy that is made again.
        yield* show(chat, view, began);
      }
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

/** Tells the harness that the turn's run is over, or that nothing more comes for it. */
const endTurn = (chat: Chat, turn: Turn, run: Run | undefined): Work<void> =>
  Effect.gen(function* ending() {
    const status =
      run === undefined || isHeld(run) ? "completed" : endOf(run.status);
    if (run !== undefined && isHeld(run)) {
      yield* remark(
        chat,
        entryOf(run.id, "held"),
        "Your message waits in T3 Code. Send it on there, or send another one here."
      );
    }
    yield* closeLeft(chat);
    yield* call(report, {
      kind: "completed",
      session_id: chat.sessionId,
      status,
      turn_id: turn.id,
      ...(status === "failed"
        ? { reason: "The agent's run failed in T3 Code." }
        : undefined),
    });
    // The harness may have handed over the next one during the report.
    if (chat.turn === turn) {
      takeUp(chat, undefined);
    }
  });

/** The chat is not this worker's, or not any more: nothing that was known of it counts. */
const letGo = (chat: Chat) => {
  chat.open = undefined;
  chat.shown = undefined;
  chat.stop = undefined;
  chat.turn = undefined;
  chat.view = undefined;
};

/** T3 no longer has the thread: whatever the chat waited for does not come. */
export const endGone = (chat: Chat): Work<void> =>
  Effect.gen(function* endsGone() {
    if (!chat.deleted && !(yield* isOurs(chat))) {
      letGo(chat);
      return;
    }
    if (chat.turn === undefined && !chat.deleted) {
      // After a restart only the harness knows that the chat still waits.
      yield* readTurn(chat);
    }
    const { turn } = chat;
    chat.view = undefined;
    if (chat.stop !== undefined) {
      chat.stop = undefined;
      yield* dropStop(chat.sessionId);
    }
    if (chat.deleted) {
      return;
    }
    if (turn === undefined) {
      // A sub-agent's question may have outlived its turn.
      yield* closeLeft(chat);
      return;
    }
    yield* remark(
      chat,
      entryOf(turn.id, "gone"),
      "This thread was deleted in T3 Code."
    );
    yield* endTurn(chat, turn, undefined);
  });

/** Brings the chat to what `view` says. */
export const sync = (chat: Chat, view: ThreadView, link: T3Link): Work<void> =>
  Effect.gen(function* syncing() {
    if (!chat.deleted && !(yield* isOurs(chat))) {
      letGo(chat);
      // Said once: whoever names threads so could fill the log as well.
      yield* sayOnChange(
        "showing a thread of T3 Code",
        "it is named like a chat that is not its own, and is left out"
      );
      return;
    }
    chat.view = view;
    const isThere = yield* prepare(chat, view);
    if (view.isDeleted) {
      yield* endGone(chat);
      return;
    }
    // For a chat a person has deleted right after it, too.
    yield* applyStop(chat, view, link);
    if (!isThere) {
      return;
    }
    if (chat.turn?.entryId !== undefined) {
      hasEntry(chat, chat.turn.entryId);
    }
    const items = inOrder(view);
    const queued = [...view.runs.values()].filter(isWaitingBehind);
    const waiting = new Set(queued.map(({ id }) => id));
    const working = workingRun(view);
    // What is over comes first, so the chat reads in T3's order. A message that still waits
    // behind a run is shown when its own run begins.
    yield* show(
      chat,
      view,
      items.filter(
        ({ runId }) =>
          runId === null || (runId !== working?.id && !waiting.has(runId))
      )
    );
    yield* closeCards(chat, view);
    const { turn } = chat;
    if (turn !== undefined) {
      const run = runOfTurn(view, turn);
      const isLost = run === undefined && turn.entryId === undefined;
      if (isLost || (run !== undefined && (isOver(run) || isHeld(run)))) {
        yield* endTurn(chat, turn, run);
      }
    }
    if (working === undefined) {
      yield* sayAsked(chat, view);
      return;
    }
    if (chat.turn === undefined) {
      yield* openTurn(chat, view, working);
    }
    yield* show(
      chat,
      view,
      items.filter(({ runId }) => runId === working.id)
    );
    yield* openCards(chat, view);
  });
