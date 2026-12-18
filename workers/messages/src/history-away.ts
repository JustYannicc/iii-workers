// messages::list while the history is away or off: the chat's backend answers, and nothing is kept. Its
// cursors are the backend's own, wrapped so that a later call tells them from a place in the store;
// a page begun through the backend goes on through it after the store is back. A cursor of the
// store cannot be followed while the store is away, so that call fails as the history away.
import { Effect, Option, Schema } from "effect";

import { ask } from "./backends.ts";
import type * as c from "./contracts.ts";
import { historyIsOn, isHistoryAway } from "./history-state.ts";
import { listFromStore } from "./history.ts";
import { split, tag } from "./ids.ts";
import { BadId } from "./model.ts";
import { note } from "./route.ts";

const ThroughJson = Schema.fromJsonString(
  Schema.Struct({ through: Schema.String })
);
const encodeThrough = Schema.encodeSync(ThroughJson);
const decodeThrough = Schema.decodeUnknownOption(ThroughJson);

const wrapped = (cursor: string) =>
  Buffer.from(encodeThrough({ through: cursor })).toString("base64url");
const unwrapped = (cursor: string) =>
  decodeThrough(Buffer.from(cursor, "base64url").toString("utf-8")).pipe(
    Option.map(({ through }) => through)
  );

type Input = typeof c.list.input.Type;

/** One page of a chat from its backend, its cursors wrapped. */
const listFromBackend = (input: Input, cursor: string | undefined) =>
  Effect.gen(function* listing() {
    const { backend, native } = yield* split(input.chat);
    const base = { chat: native };
    const from = cursor === undefined ? base : { ...base, cursor };
    const asked =
      input.direction === undefined
        ? from
        : { ...from, direction: input.direction };
    const answer = yield* ask(backend, (b) => b.list, asked);
    const out = {
      has_more: answer.has_more,
      messages: answer.messages.map(tag(backend).message),
    };
    const withOlder =
      answer.older === undefined
        ? out
        : { ...out, older: wrapped(answer.older) };
    const page =
      answer.newer === undefined
        ? withOlder
        : { ...withOlder, newer: wrapped(answer.newer) };
    yield* note({ backend, from: "backend", listed: page.messages.length });
    return page;
  });

/**
 * messages::list: from the store (history.ts); from the backend while the history is off or away,
 * or for a cursor the backend's page gave. Off, a cursor is the backend's or refused, never one
 * of the store's.
 */
export const listHistory = (input: Input) =>
  Effect.gen(function* listing() {
    const through =
      input.cursor === undefined ? Option.none() : unwrapped(input.cursor);
    if (Option.isSome(through)) {
      return yield* listFromBackend(input, through.value);
    }
    if (!(yield* historyIsOn)) {
      yield* note({ history_off: true });
      if (input.cursor !== undefined) {
        return yield* new BadId({
          id: input.cursor,
          reason:
            "not a cursor this function gave out while the history is off",
        });
      }
      return yield* listFromBackend(input, undefined);
    }
    return yield* listFromStore(input).pipe(
      Effect.catchIf(isHistoryAway, (away) =>
        input.cursor === undefined
          ? note({ history_away: true }).pipe(
              Effect.andThen(listFromBackend(input, undefined))
            )
          : Effect.fail(away)
      )
    );
  });
