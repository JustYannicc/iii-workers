// How the hub reaches its backends: the backend from an id, the network's id in its place, and
// for listings across backends, which to ask and how their pages join. Message text never goes
// on a wide event: only backends, networks and counts.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import type { BackendContracts } from "./backend.ts";
import { ask, running } from "./backends.ts";
import type { Gathered } from "./backends.ts";
import {
  cursorOf,
  joinCursors,
  split,
  splitCursors,
  splitSame,
} from "./ids.ts";
import { BadId } from "./model.ts";

/** What a hub function learned, for its wide event: counts, backends and flags, never content. */
type Noted = Readonly<Record<string, string | number | boolean | undefined>>;

export const note = (fields: Noted) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ messages: fields });
  });

/** Asks the backend of one id with the network's id in its place. */
export const via = <
  K extends string,
  I extends Readonly<Record<K, string>>,
  O,
  E,
>(
  key: K,
  input: I,
  pick: (contracts: BackendContracts) => FunctionSpec<I, O, E>
) =>
  split(input[key]).pipe(
    Effect.tap(({ backend }) => note({ backend })),
    Effect.flatMap(({ backend, native }) =>
      ask(backend, pick, { ...input, [key]: native }).pipe(
        Effect.map((answer) => ({ answer, backend }))
      )
    )
  );
export const viaChat = <I extends { readonly chat: string }, O, E>(
  input: I,
  pick: (contracts: BackendContracts) => FunctionSpec<I, O, E>
) => via("chat", input, pick);

/**
 * The page across backends: `older` joins the cursors of those with more before their page, so
 * paging back ends when none has. A backend that could not answer is said to have not answered,
 * with the cursor that asks it again where it was; it does not keep `has_more` true.
 */
export const pageAcross = (
  gathered: Gathered<{ readonly older?: string; readonly has_more: boolean }>,
  own: (backend: string) => { readonly cursor?: string }
) => {
  const older = joinCursors(
    Object.fromEntries(
      gathered.answers.map(({ answer, backend }) => [
        backend,
        answer.has_more ? answer.older : undefined,
      ])
    )
  );
  const unanswered = gathered.unanswered.map(({ backend, reason }) => {
    const { cursor } = own(backend);
    const missing = { backend, reason };
    return cursor === undefined
      ? missing
      : { ...missing, cursor: cursorOf(backend, cursor) };
  });
  const page = { has_more: older !== undefined, unanswered };
  return older === undefined ? page : { ...page, older };
};

/**
 * Which backends a listing asks: the one an account or chat names (several named must share it),
 * else those a cursor still has more for, else every running one. The input goes on without the
 * hub's cursor; each backend gets its own from `own`.
 */
export const plan = <I extends { readonly cursor?: string }>(
  input: I,
  named: readonly (string | undefined)[]
) =>
  Effect.gen(function* planning() {
    const ids = named.filter((each) => each !== undefined);
    const same = ids.length === 0 ? undefined : yield* splitSame(ids);
    const cursors =
      input.cursor === undefined
        ? undefined
        : yield* splitCursors(input.cursor);
    let backends: readonly string[];
    if (same?.backend !== undefined) {
      backends = [same.backend];
    } else if (cursors === undefined) {
      backends = yield* running;
    } else {
      backends = Object.keys(cursors);
    }
    // A cursor given out for another call holds no page of the backend named here: refuse it
    // rather than hand a backend something that is not its own.
    const missing = backends.find(
      (backend) => cursors !== undefined && cursors[backend] === undefined
    );
    if (missing !== undefined && input.cursor !== undefined) {
      return yield* new BadId({
        id: input.cursor,
        reason: `it holds no page of ${missing}`,
      });
    }
    const { cursor: _hubs, ...rest } = input;
    const own = (backend: string): { readonly cursor?: string } => {
      const cursor = cursors?.[backend];
      return cursor === undefined ? {} : { cursor };
    };
    return { backends, natives: same?.natives ?? [], own, rest };
  });

const time = (at?: string) => {
  const parsed = Date.parse(at ?? "");
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
};
/** Newest first by time, whatever offset each backend wrote it in; undated last. */
export const newestFirst = (a?: string, b?: string) => {
  const [x, y] = [time(a), time(b)];
  if (x === y) {
    return 0;
  }
  return x > y ? -1 : 1;
};
