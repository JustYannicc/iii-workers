// T3's questions as cards in the chat: opened when T3 asks, taken back when T3 has its answer.
// Which question has which card follows from the ids, so a restart loses none.
import { Clock, Effect, Semaphore } from "effect";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { MOST_CARDS } from "../limits.ts";
import { cardFor, isAsking, isOpen } from "./cards.ts";
import { isFull, remark, write } from "./chat.ts";
import type { Chat, Turn, Work } from "./chat.ts";
import { cardEntries } from "./entries.ts";
import { cardOf, entryOf, entryOfCard } from "./ids.ts";
import { keepOpened, openedCards } from "./record.ts";
import { openCard, openCards as openCardsOf, withdrawCard } from "./stock.ts";
import { isWorking } from "./thread.ts";
import type { ThreadView } from "./thread.ts";

type Asking = Parameters<typeof cardFor>[0];

/** What T3 asks, and whether it still waits: a run that is over asks nothing any more. */
const questions = (view: ThreadView) =>
  [...view.items.values()].flatMap((item) => {
    if (!isAsking(item)) {
      return [];
    }
    const run = view.runs.get(item.runId ?? "");
    const waits = isOpen(item) && (run === undefined || isWorking(run));
    return [{ item, waits }];
  });

/** The harness answered, and refused. Any other failure is iii's own, and the call is made again. */
const isRefused = ({ code }: CallFailed) => code === "invocation_failed";

/** The turn is over: the run's next turn gets the card. */
const isStale = ({ message }: CallFailed) => message.includes("stale_turn");

const ONLY_THERE =
  "The agent asks something that can only be answered in T3 Code.";

const DAY = 86_400_000;
const oneAtATime = Semaphore.makeUnsafe(1);

/** Whether one more card may be opened today, in whichever chat; it is counted then. */
const mayOpen: Work<boolean> = oneAtATime.withPermits(1)(
  Effect.gen(function* counting() {
    const now = yield* Clock.currentTimeMillis;
    const today = (yield* openedCards).filter((at) => now - at < DAY);
    if (today.length >= MOST_CARDS.aDay) {
      return false;
    }
    yield* keepOpened([...today, now]);
    return true;
  })
);

/** Shows T3's question as a card, or says that only T3 can show it. */
const showCard = (
  chat: Chat,
  turn: Turn,
  item: Asking,
  id: string
): Work<void> =>
  Effect.gen(function* showing() {
    const asked = cardFor(item);
    if (
      asked === undefined ||
      JSON.stringify(asked).length > MOST_CARDS.size ||
      chat.open.size >= MOST_CARDS.ofOneChat ||
      !(yield* mayOpen)
    ) {
      chat.settled.add(id);
      yield* remark(chat, entryOf(item.id), ONLY_THERE);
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
            yield* remark(chat, entryOf(item.id), ONLY_THERE);
          }
        })
      )
    );
    if (card === undefined) {
      chat.settled.add(id);
      return;
    }
    chat.open.add(id);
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

/** Opens a card for each question T3 waits on. */
export const openCards = (chat: Chat, view: ThreadView): Work<void> =>
  Effect.gen(function* opening() {
    const { turn } = chat;
    if (turn === undefined) {
      return;
    }
    for (const { item, waits } of questions(view)) {
      const id = cardOf(turn.id, item.requestId);
      const isShown = chat.shown?.has(entryOfCard(turn.id, id)) === true;
      if (waits && !chat.settled.has(id)) {
        if (isShown) {
          // From before a restart.
          chat.open.add(id);
        } else if (!(yield* isFull(chat))) {
          yield* showCard(chat, turn, item, id);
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
    Effect.catchIf(isRefused, () => Effect.void)
  );

/** Takes back every card: nobody waits for an answer any more. */
export const closeAllCards = (chat: Chat): Work<void> =>
  call(openCardsOf, { session_id: chat.sessionId, state: "open" }).pipe(
    Effect.flatMap(({ entries }) =>
      Effect.forEach(entries, ({ question_id: id }) => takeBack(chat, id), {
        discard: true,
      })
    )
  );

/** Takes back the cards of this turn whose question was answered in T3, or is over. */
export const closeCards = (chat: Chat, view: ThreadView): Work<void> =>
  Effect.gen(function* closing() {
    const { turn } = chat;
    if (turn === undefined) {
      return;
    }
    for (const { item, waits } of questions(view)) {
      const id = cardOf(turn.id, item.requestId);
      const isShown = chat.shown?.has(entryOfCard(turn.id, id)) === true;
      if (!waits && (isShown || chat.open.has(id)) && !chat.settled.has(id)) {
        yield* takeBack(chat, id);
        chat.open.delete(id);
        chat.settled.add(id);
      }
    }
  });

/** The question this card stands for, while T3 waits for its answer. */
export const questionOf = (view: ThreadView, turnId: string, card: string) =>
  questions(view).find(
    ({ item, waits }) => waits && cardOf(turnId, item.requestId) === card
  )?.item;
