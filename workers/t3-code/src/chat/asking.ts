// T3's questions as cards in the chat: opened when T3 asks, taken back when T3 has its answer.
// Which question has which card follows from the ids, so a restart loses none.
import { Clock, Effect } from "effect";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { MOST_CARDS } from "../limits.ts";
import { mayOpen, notOpened } from "./allowance.ts";
import { cardFor, isAsking, isOpen } from "./cards.ts";
import { isFull, remark, write } from "./chat.ts";
import type { Chat, Turn, Work } from "./chat.ts";
import { cardEntries } from "./entries.ts";
import { cardOf, entryOf, entryOfCard } from "./ids.ts";
import { openCard, openCards as openCardsOf, withdrawCard } from "./stock.ts";
import { isWorking } from "./thread.ts";
import type { ThreadView } from "./thread.ts";

type Asking = Parameters<typeof cardFor>[0];

/**
 * What T3 asks, and whether it still waits. A run that is over asks nothing any more, unless T3's
 * list says otherwise: some questions outlive their run or a restart of T3.
 */
const questions = ({ waitsFor }: Chat, view: ThreadView) =>
  [...view.items.values()].flatMap((item) => {
    if (!isAsking(item)) {
      return [];
    }
    const run = view.runs.get(item.runId ?? "");
    const waits =
      isOpen(item) &&
      (run === undefined || isWorking(run) || item.requestId === waitsFor);
    return [{ item, waits }];
  });

/** The harness answered, and refused. Any other failure is iii's own, and the call is made again. */
const isRefused = ({ code }: CallFailed) => code === "invocation_failed";

/** The turn is over: the run's next turn gets the card. */
const isStale = ({ message }: CallFailed) => message.includes("stale_turn");

/** For the person, when the question has no card here. */
const askedThere = ({ type }: Asking) =>
  type === "approval_request"
    ? "The agent waits for a permission. Look at it and answer it in T3 Code."
    : "The agent waits for an answer to a question that can only be answered in T3 Code.";

const sizeOf = (asked: ReturnType<typeof cardFor>) =>
  Buffer.byteLength(JSON.stringify(asked));

/** Shows T3's question as a card, or says that only T3 can show it. */
const showCard = (
  chat: Chat,
  turn: Turn,
  item: Asking,
  id: string,
  open: Map<string, string>
): Work<void> =>
  Effect.gen(function* showing() {
    const asked = cardFor(item);
    if (
      asked === undefined ||
      (!open.has(id) &&
        (open.size >= MOST_CARDS.ofOneChat ||
          !(yield* mayOpen(chat.sessionId, sizeOf(asked)))))
    ) {
      chat.settled.add(id);
      yield* remark(chat, entryOf(item.id), askedThere(item));
      return;
    }
    const card = yield* call(openCard, {
      question_id: id,
      request: { questions: asked },
      session_id: chat.sessionId,
      turn_id: turn.id,
    }).pipe(
      Effect.catchIf(isRefused, (refusal) =>
        Effect.gen(function* refused() {
          yield* Effect.logWarning("iii did not take a question of T3 Code");
          if (!isStale(refusal)) {
            yield* remark(chat, entryOf(item.id), askedThere(item));
          }
        })
      )
    );
    if (card === undefined) {
      chat.settled.add(id);
      yield* notOpened(chat.sessionId, sizeOf(asked));
      return;
    }
    open.set(id, turn.id);
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.forEach(
      cardEntries(
        {
          card,
          id,
          model: chat.view?.model,
          questions: asked,
          turnId: turn.id,
        },
        now
      ),
      (entry) => write(chat, entry),
      { discard: true }
    );
  });

/** The cards of the chat that are open in iii, which knows it best: a restart forgets them. */
const openIn = (chat: Chat): Work<Map<string, string>> =>
  Effect.gen(function* reading() {
    if (chat.open !== undefined) {
      return chat.open;
    }
    const { turn } = chat;
    const { entries } = yield* call(openCardsOf, {
      session_id: chat.sessionId,
      state: "open",
    });
    const open = new Map(
      entries.map(({ question_id: id, turn_id: turnId }) => [id, turnId])
    );
    if (chat.turn === turn) {
      chat.open = open;
    }
    return open;
  });

/** The open card of this question, whichever turn it was opened in. */
const cardAmong = (open: ReadonlyMap<string, string>, { requestId }: Asking) =>
  [...open].find(([id, turnId]) => cardOf(turnId, requestId) === id)?.[0];

/** Whether the chat shows this request of T3's already: on an open card, or in a line of its own. */
export const isShownAsked = (chat: Chat, requestId: string): Work<boolean> =>
  Effect.gen(function* looking() {
    const item = [...(chat.view?.items.values() ?? [])].find(
      (one) => isAsking(one) && one.requestId === requestId
    );
    return (
      item !== undefined &&
      isAsking(item) &&
      (chat.shown?.has(entryOf(item.id)) === true ||
        cardAmong(yield* openIn(chat), item) !== undefined)
    );
  });

/** Opens a card for each question T3 waits on. */
export const openCards = (chat: Chat, view: ThreadView): Work<void> =>
  Effect.gen(function* opening() {
    const { turn } = chat;
    if (turn === undefined) {
      return;
    }
    for (const { item, waits } of questions(chat, view)) {
      const id = cardOf(turn.id, item.requestId);
      if (
        waits &&
        !chat.settled.has(id) &&
        // Answered in iii a moment ago, before a restart.
        chat.shown?.has(entryOfCard(turn.id, id)) !== true
      ) {
        const open = yield* openIn(chat);
        // One of this turn that is open, but not in the chat, was cut off half way.
        const isElsewhere = (cardAmong(open, item) ?? id) !== id;
        if (!isElsewhere && !(yield* isFull(chat))) {
          yield* showCard(chat, turn, item, id, open);
        }
      }
    }
  });

const takeBack = (chat: Chat, id: string) =>
  call(withdrawCard, {
    question_id: id,
    reason: "answered_in_terminal",
    session_id: chat.sessionId,
  }).pipe(
    // Swallowed on purpose: the harness refuses a card that is answered already.
    Effect.catchIf(isRefused, () => Effect.void),
    Effect.andThen(
      Effect.sync(() => {
        chat.open?.delete(id);
        chat.settled.add(id);
      })
    )
  );

/** The question this card stands for, while T3 waits for its answer. */
export const questionOf = (chat: Chat, turnId: string, card: string) =>
  (chat.view === undefined ? [] : questions(chat, chat.view)).find(
    ({ item, waits }) => waits && cardOf(turnId, item.requestId) === card
  )?.item;

/**
 * Takes back the open cards whose question T3 no longer waits on, as a turn ends: the harness does
 * that only for a turn it ends itself. A sub-agent in the background may still wait for its answer.
 */
export const closeLeft = (chat: Chat): Work<void> =>
  Effect.gen(function* closing() {
    for (const [id, turnId] of yield* openIn(chat)) {
      if (questionOf(chat, turnId, id) === undefined) {
        yield* takeBack(chat, id);
      }
    }
  });

/** Takes back the cards whose question was answered in T3, or is over. */
export const closeCards = (chat: Chat, view: ThreadView): Work<void> =>
  Effect.gen(function* closing() {
    const over = questions(chat, view).filter(({ waits }) => !waits);
    if (over.length === 0) {
      return;
    }
    const open = yield* openIn(chat);
    if (open.size === 0) {
      return;
    }
    for (const { item } of over) {
      const id = cardAmong(open, item);
      if (id !== undefined) {
        yield* takeBack(chat, id);
      }
    }
  });
