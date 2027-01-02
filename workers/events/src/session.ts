// A session followed in both directions: from its id to its own event (once it has ended) and
// the invocations that touched it, and on to the session that continues it. Events name their
// sessions the way iii-effect writes them: a session's own event at `session.{id, name, key}`,
// with `session.continues` when it continues another; an invocation at `session.<name>.{id, key}`.
import { Effect } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { invalid } from "./ask.ts";
import { session } from "./contracts.ts";
import { cursorOf, markOf, readCursor } from "./cursor.ts";
import { find } from "./drive.ts";
import { sessionsOf, shaped } from "./shape.ts";

// Where an event names a session's id: its own event at `session.id`, an invocation that
// touched it at `session.<name>.id`. Its key sits beside it.
const SESSION_ID = /^session\.(?:[^.]+\.)?id$/u;
const SESSION_KEY = /^session\.(?:[^.]+\.)?key$/u;

/** What to say when no event belongs to the session asked for: most often a key was given. */
const sessionHints = (asked: string) =>
  Effect.gen(function* hintsOfSession() {
    const byKey = yield* find({
      conditions: [{ fields: SESSION_KEY, kind: "equals", value: asked }],
      limit: 1,
    });
    const ref = byKey.hits
      .flatMap(({ event }) => sessionsOf(event))
      .find(({ key }) => key === asked);
    return [
      ref === undefined
        ? "no stored event belongs to a session with this id: it may be older than what is kept (events::status), or not a session id (each event of events::search names its sessions under `sessions`)"
        : `${JSON.stringify(asked)} is a session's key, not its id: its newest session is ${ref.id}`,
    ];
  });

/** The id of the session whose own event says it continues `id`, once that one has ended. */
const continuedBy = (id: string) =>
  Effect.gen(function* successorOf() {
    const next = yield* find({
      conditions: [{ field: "session.continues", kind: "equals", value: id }],
      limit: 1,
    });
    return next.hits
      .flatMap(({ event }) => sessionsOf(event))
      .find((ref) => ref.own && ref.continues === id)?.id;
  });

export const sessionLive = implement(session, (input) =>
  Effect.gen(function* sessionHandler() {
    const log = yield* EvlogLogger;
    // Not under `session`: that is where events name the sessions they belong to.
    log.set({ lookup: { session: input.id } });
    if (input.id.trim() === "") {
      return yield* invalid("id is empty");
    }
    const limit = input.limit ?? 100;
    const mark = markOf({ where: { session: input.id } });
    const before =
      input.cursor === undefined ? undefined : readCursor(input.cursor, mark);
    if (before === "foreign" || before === "malformed") {
      return yield* invalid(
        "Pass next from a lookup of the same session as cursor"
      );
    }
    const found = yield* find({
      before,
      conditions: [{ fields: SESSION_ID, kind: "equals", value: input.id }],
      // The session's own event is one more than the invocations asked for.
      limit: limit + 1,
    });
    // Only an event that names the session the way iii-effect does belongs to it.
    const refOf = (event: Record<string, unknown>, own: boolean) =>
      sessionsOf(event).find((ref) => ref.own === own && ref.id === input.id);
    const own = found.hits.find(
      ({ event }) => refOf(event, true) !== undefined
    );
    const touches = found.hits.filter(
      ({ event }) => refOf(event, false) !== undefined
    );
    const invocations = touches.slice(0, limit).toReversed();
    // If the extra hit was another invocation, include it on the next page.
    const resume = touches.length > limit ? invocations[0]?.id : found.next;
    const continues =
      own === undefined ? undefined : refOf(own.event, true)?.continues;
    const next = yield* continuedBy(input.id);
    log.set({
      lookup: {
        continuedBy: next,
        continues,
        ended: own !== undefined,
        invocations: invocations.length,
      },
    });
    const hints =
      before === undefined &&
      resume === undefined &&
      own === undefined &&
      invocations.length === 0
        ? yield* sessionHints(input.id)
        : [];
    const answer: Types.Mutable<typeof session.output.Type> = {
      ...(next === undefined ? {} : { continuedBy: next }),
      ...(continues === undefined ? {} : { continues }),
      ...(hints.length === 0 ? {} : { hints }),
      invocations: invocations.map((hit) => shaped(hit)),
      ...(own === undefined ? {} : { session: shaped(own) }),
      ...(found.stopped === undefined ? {} : { stopped: found.stopped }),
    };
    if (resume !== undefined) {
      answer.next = cursorOf(resume, mark);
    }
    return answer;
  })
);
