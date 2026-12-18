// messages::list while the history is away or off: the chat's backend answers, and nothing is kept. Its
// cursors are the backend's own under the backend's name (`cursorOf`, the joined form with one
// backend), so a later call tells them from a place in the store and pages only that backend's
// chats with them; a page begun through the backend goes on through it after the store is back. A
// cursor of the store cannot be followed while the store is away, so that call fails as the
// history away.
import { Effect, Option } from "effect";

import { ask } from "./backends.ts";
import type * as c from "./contracts.ts";
import { historyIsOn, isHistoryAway } from "./history-state.ts";
import { listFromStore } from "./history.ts";
import { backendCursor, cursorOf, split, tag } from "./ids.ts";
import { BadId } from "./model.ts";
import { note } from "./route.ts";

type Input = typeof c.list.input.Type;

/** One page of a chat from its backend, its cursors under the backend's name. */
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
        : { ...out, older: cursorOf(backend, answer.older) };
    const page =
      answer.newer === undefined
        ? withOlder
        : { ...withOlder, newer: cursorOf(backend, answer.newer) };
    yield* note({ backend, from: "backend", listed: page.messages.length });
    return page;
  });

/**
 * A page through the backend a cursor names, which must be the chat's: another backend's cursor
 * holds no page of this chat and is refused before any backend is asked.
 */
const listThrough = (
  input: Input,
  given: string,
  bound: { readonly backend: string; readonly cursor: string }
) =>
  Effect.gen(function* through() {
    const { backend } = yield* split(input.chat);
    if (bound.backend !== backend) {
      yield* note({ cursor_mismatch: "backend" });
      return yield* new BadId({
        id: given,
        reason: "it pages a chat of another backend",
      });
    }
    return yield* listFromBackend(input, bound.cursor);
  });

/**
 * messages::list: from the store (history.ts); from the backend while the history is off or away,
 * or for a cursor the backend's page gave. Off, a cursor is the backend's or refused, never one
 * of the store's.
 */
export const listHistory = (input: Input) =>
  Effect.gen(function* listing() {
    const given = input.cursor;
    const bound = given === undefined ? Option.none() : backendCursor(given);
    if (given !== undefined && Option.isSome(bound)) {
      return yield* listThrough(input, given, bound.value);
    }
    if (!(yield* historyIsOn)) {
      yield* note({ history_off: true });
      if (given !== undefined) {
        return yield* new BadId({
          id: given,
          reason:
            "not a cursor this function gave out while the history is off",
        });
      }
      return yield* listFromBackend(input, undefined);
    }
    return yield* listFromStore(input).pipe(
      Effect.catchIf(isHistoryAway, (away) =>
        given === undefined
          ? note({ history_away: true }).pipe(
              Effect.andThen(listFromBackend(input, undefined))
            )
          : Effect.fail(away)
      )
    );
  });
