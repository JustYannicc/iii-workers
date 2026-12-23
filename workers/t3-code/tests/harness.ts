// A stand-in for iii's harness and session manager, as far as a chat of another worker's agent
// needs them. How each answers was read from their source (harness 1.22.0, session-manager 1.7.3)
// and seen on an engine: a repeated entry id adds nothing, a repeated key answers the first turn,
// a message during a turn waits, and the harness hands over a turn during the send itself.
import { Effect } from "effect";
import type { Schema } from "effect";
import { call, implement } from "iii-effect";

import { takeTurn, turnEnded } from "../src/chat/contracts.ts";
import {
  append,
  chatAbout,
  deleteChat,
  ensureChat,
  listChats,
  messages,
  openCard,
  openCards,
  patchMeta,
  report,
  send,
  turnStatus,
  update,
  withdrawCard,
} from "../src/chat/stock.ts";
import type { Message } from "../src/chat/stock.ts";

interface Picked {
  readonly model: string;
  readonly provider: string;
}

/** What the console's model picker names with every message. */
const USUAL: Picked = { model: "m", provider: "codex" };

interface Session {
  /** The agent iii runs the chat with. */
  agent: string;
  draft: string;
  cards: Map<string, string>;
  /** The turn each card was opened in. */
  cardTurns: Map<string, string>;
  entries: Map<string, Message>;
  metadata: Record<string, Schema.Json>;
  queue: { entryId: string; message: Message }[];
  title: string;
  turn?: { id: string; status: string };
}

/** The store reads JSON as Rust does: half of a pair is an error there, and nobody answers. */
const refuseHalves = (sent: Message) => {
  if (
    !JSON.stringify(sent)
      .replaceAll(/\\ud[89a-f]/gu, "\uD800")
      .isWellFormed()
  ) {
    throw new Error("lone surrogate in hex escape");
  }
};

export const harness = () => {
  const sessions = new Map<string, Session>();
  const sent = new Map<string, string>();
  let turns = 0;
  let isAway = false;
  /** The next one is handed over only after this, as when iii is busy. */
  let handOver: Effect.Effect<unknown> | undefined;
  let refusals = 0;
  const looks = new Map<string, number>();
  let renamed = 0;
  let patches = 0;

  const sessionOf = (id: string) => {
    const known = sessions.get(id);
    if (known !== undefined) {
      return known;
    }
    const made: Session = {
      agent: "t3-code",
      cards: new Map(),
      cardTurns: new Map(),
      draft: "",
      entries: new Map(),
      metadata: {},
      queue: [],
      title: "",
    };
    sessions.set(id, made);
    return made;
  };

  /** Starts a turn as the harness does: the entry first, then the worker, all in one call. */
  const begin = (
    sessionId: string,
    entryId: string,
    message: Message,
    picked: Picked = USUAL
  ) =>
    Effect.gen(function* beginTurn() {
      const session = sessionOf(sessionId);
      if (!session.entries.has(entryId)) {
        session.entries.set(entryId, message);
      }
      turns += 1;
      const turn = { id: `t_${turns}`, status: "running" };
      session.turn = turn;
      yield* call(takeTurn, {
        message,
        ...picked,
        session_id: sessionId,
        turn_id: turn.id,
        user_entry_id: entryId,
      }).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            turn.status = "failed";
          })
        )
      );
      return turn.id;
    });

  /** A person writes in the console. */
  const write = (
    sessionId: string,
    text: string,
    timestamp: number,
    picked?: Picked
  ) => {
    const message: Message = {
      content: [{ text, type: "text" }],
      role: "user",
      timestamp,
    };
    const entryId = `e_${sessionId}_${sessionOf(sessionId).entries.size}_${text.length}`;
    return begin(sessionId, entryId, message, picked).pipe(
      Effect.map((turnId) => ({ entryId, turnId }))
    );
  };

  const live = [
    implement(ensureChat, ({ harness: agent, metadata, session_id, title }) =>
      Effect.sync(() => {
        const created = !sessions.has(session_id);
        const session = sessionOf(session_id);
        if (created) {
          session.agent = agent;
          session.title = title;
          session.metadata = { ...metadata };
        }
        return {
          created,
          meta: { metadata: session.metadata, title: session.title },
        };
      })
    ),
    implement(chatAbout, ({ session_id }) =>
      Effect.sync(() => {
        looks.set(session_id, (looks.get(session_id) ?? 0) + 1);
        const session = sessions.get(session_id);
        return session === undefined
          ? null
          : {
              meta: {
                draft: session.draft,
                harness: session.agent,
                metadata: session.metadata,
                title: session.title,
              },
            };
      })
    ),
    implement(listChats, () =>
      Effect.sync(() => ({
        sessions: [...sessions].map(([session_id, { turn }]) => ({
          session_id,
          status: turn?.status === "running" ? "working" : "done",
        })),
      }))
    ),
    implement(patchMeta, ({ session_id, set, title }) =>
      Effect.sync(() => {
        patches += 1;
        const session = sessionOf(session_id);
        Object.assign(session.metadata, set);
        if (title !== undefined) {
          renamed += 1;
          session.title = title;
        }
        return {};
      })
    ),
    implement(deleteChat, ({ session_id }) =>
      Effect.sync(() => ({ deleted: sessions.delete(session_id) }))
    ),
    implement(append, ({ entry_id, message, session_id }) =>
      Effect.sync(() => {
        refuseHalves(message);
        if (isAway) {
          refusals += 1;
          throw new Error("the session store is away");
        }
        if (
          message.role === "assistant" &&
          (message.model === undefined || message.provider === undefined)
        ) {
          throw new Error("invalid request: missing field `model`");
        }
        if (!sessions.has(session_id)) {
          throw new Error("session/not_found");
        }
        const { entries } = sessionOf(session_id);
        if (!entries.has(entry_id)) {
          entries.set(entry_id, message);
        }
        return { entry_id };
      })
    ),
    implement(update, ({ content, entry_id, session_id, streaming }) =>
      Effect.sync(() => {
        const { entries } = sessionOf(session_id);
        const before = entries.get(entry_id);
        if (before !== undefined) {
          entries.set(entry_id, {
            ...before,
            content,
            streaming: streaming === true,
          });
        }
        return { updated: before !== undefined };
      })
    ),
    implement(messages, ({ session_id }) =>
      Effect.sync(() => ({
        messages: [...sessionOf(session_id).entries].map(
          ([entry_id, message]) => ({ entry_id, message })
        ),
      }))
    ),
    implement(turnStatus, ({ session_id }) =>
      Effect.sync(() => {
        const turn = sessions.get(session_id)?.turn;
        return turn === undefined
          ? null
          : { status: turn.status, turn_id: turn.id };
      })
    ),
    implement(send, ({ idempotency_key: key, message, session_id }) =>
      Effect.gen(function* sending() {
        refuseHalves(message);
        if (
          message.role === "user" &&
          message.content[0]?.text?.startsWith("/compact") === true
        ) {
          throw new Error("unsupported_by_harness");
        }
        const first = sent.get(key);
        if (first !== undefined) {
          return { turn_id: first };
        }
        const session = sessionOf(session_id);
        const entryId = `e_idem_${key}`;
        if (session.turn?.status === "running") {
          session.queue.push({ entryId, message });
          return { queued: true, turn_id: session.turn.id };
        }
        const id = yield* begin(session_id, entryId, message);
        sent.set(key, id);
        return { turn_id: id };
      })
    ),
    implement(report, ({ session_id, status, turn_id }) =>
      Effect.gen(function* reporting() {
        const session = sessionOf(session_id);
        if (session.turn?.id !== turn_id || session.turn.status !== "running") {
          return { ok: false };
        }
        session.turn.status = status;
        const next = session.queue.shift();
        if (next !== undefined) {
          const begun = begin(session_id, next.entryId, next.message);
          yield* handOver === undefined
            ? begun
            : handOver.pipe(Effect.andThen(begun), Effect.forkDetach);
        }
        return { ok: true };
      })
    ),
    implement(openCard, ({ question_id, session_id, turn_id }) =>
      Effect.sync(() => {
        const { cards, cardTurns, turn } = sessionOf(session_id);
        if (turn?.id !== turn_id || turn.status !== "running") {
          throw new Error('handler error: {"code":"stale_turn","message":"…"}');
        }
        cards.set(question_id, "open");
        cardTurns.set(question_id, turn_id);
        return { question_id, status: "awaiting_answer" };
      })
    ),
    implement(openCards, ({ session_id }) =>
      Effect.sync(() => ({
        entries: [...sessionOf(session_id).cards].flatMap(
          ([question_id, state]) =>
            state === "open"
              ? [
                  {
                    question_id,
                    turn_id:
                      sessionOf(session_id).cardTurns.get(question_id) ?? "",
                  },
                ]
              : []
        ),
      }))
    ),
    implement(withdrawCard, ({ question_id, session_id }) =>
      Effect.sync(() => {
        sessionOf(session_id).cards.set(question_id, "withdrawn");
        return {};
      })
    ),
  ] as const;

  /** The harness ends the turn by itself and says so, as after its own time limits. */
  const lapse = (sessionId: string) =>
    Effect.gen(function* lapsing() {
      const { turn } = sessionOf(sessionId);
      if (turn !== undefined) {
        turn.status = "failed";
        // It takes back the cards of a turn it ends itself, and of no other.
        const session = sessionOf(sessionId);
        for (const [id, state] of session.cards) {
          if (state === "open" && session.cardTurns.get(id) === turn.id) {
            session.cards.set(id, "withdrawn");
          }
        }
        yield* call(turnEnded, {
          input: { session_id: sessionId, turn_id: turn.id },
        });
      }
    });

  return {
    /** How often this chat was asked about. */
    asked: (sessionId: string) => looks.get(sessionId) ?? 0,
    /** The session store stops taking entries, or takes them again. */
    away: (now: boolean) => {
      isAway = now;
    },
    /** Has every queued message handed over only after `wait`. */
    handOverAfter: (wait: Effect.Effect<unknown>) => {
      handOver = wait;
    },
    lapse,
    live,
    /** A chat stands in the store. */
    make: (sessionId: string) => {
      sessionOf(sessionId);
    },
    patched: () => patches,
    refused: () => refusals,
    renamed: () => renamed,
    sessions,
    write,
  };
};
