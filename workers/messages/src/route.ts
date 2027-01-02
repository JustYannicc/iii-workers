// How the hub reaches its backends: the backend from an id, the network's id in its place, and
// for listings across backends, which to ask and how their pages join. Message text never goes
// on a wide event: only backends, networks and counts.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { reader, uncheckedReason } from "./agents.ts";
import type { BackendContracts } from "./backend.ts";
import {
  ask,
  missingAt,
  running,
  silentAt,
  unconnectedAt,
} from "./backends.ts";
import type { SaysMissing } from "./backends.ts";
import {
  cursorOf,
  joinCursors,
  split,
  splitCursors,
  splitSame,
} from "./ids.ts";
import { BadId } from "./model.ts";
import { accountsSeen } from "./networks.ts";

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

/** The networks a listing left out, for its answer: nothing when it left none out. */
export const leftOutOf = (networks: Iterable<string>) => {
  const names = [...new Set(networks)].toSorted();
  return names.length === 0 ? {} : { networks_left_out: names };
};

/**
 * One thing a listing asks: a backend for everything it has, or for one account of it. `key`
 * names it in the joined cursor: the backend's name, or the account's id.
 */
export interface Asked {
  readonly key: string;
  readonly backend: string;
  /** The account's id as its backend has it; none when the backend is asked for everything. */
  readonly account: string | undefined;
}

/** What could not answer, or could not be checked, and why. */
interface Missing {
  readonly asked: Asked;
  readonly reason: string;
}

/** A network that did not answer its backend, or has an account cut off, as a listing says it. */
type Silent = ReturnType<typeof silentAt>[number];

/** What each asked answered, and what is missing. */
interface Answers<A> {
  readonly answers: readonly { readonly answer: A; readonly asked: Asked }[];
  readonly missing: readonly Missing[];
}

/**
 * Asks each at once; one failing leaves the rest. The one that an account or chat was named of fails
 * the call: an empty answer would read as if nothing were there.
 */
export const askEach = <A, E extends { readonly message: string }, R>(
  planned: {
    readonly asks: readonly Asked[];
    readonly natives: readonly string[];
  },
  one: (asked: Asked) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* asking() {
    const { asks, natives } = planned;
    const [only] = asks;
    if (natives.length > 0 && only !== undefined) {
      const named: Answers<A> = {
        answers: [{ answer: yield* one(only), asked: only }],
        missing: [],
      };
      return named;
    }
    const results = yield* Effect.forEach(
      asks,
      (asked) =>
        one(asked).pipe(
          Effect.result,
          Effect.map((result) => ({ asked, result }))
        ),
      { concurrency: "unbounded" }
    );
    const gathered: Answers<A> = {
      answers: results.flatMap(({ asked, result }) =>
        result._tag === "Success" ? [{ answer: result.success, asked }] : []
      ),
      missing: results.flatMap(({ asked, result }) =>
        result._tag === "Failure"
          ? [{ asked, reason: result.failure.message }]
          : []
      ),
    };
    return gathered;
  });

/**
 * The page across backends: `older` joins the cursors of those with more before their page, so
 * paging back ends when none has. A backend that could not answer is said to have not answered,
 * with the cursor that asks it again where it was; it does not keep `has_more` true.
 */
export const pageAcross = (
  gathered: Answers<
    {
      readonly older?: string;
      readonly has_more: boolean;
    } & SaysMissing
  >,
  planned: {
    readonly leftOut: ReadonlySet<string>;
    readonly own: (key: string) => { readonly cursor?: string };
    readonly silent: readonly Silent[];
    readonly unchecked: readonly Missing[];
  }
) => {
  const older = joinCursors(
    Object.fromEntries(
      gathered.answers.map(({ answer, asked }) => [
        asked.key,
        answer.has_more ? answer.older : undefined,
      ])
    )
  );
  const unanswered = [...gathered.missing, ...planned.unchecked].map(
    ({ asked, reason }) => {
      const { cursor } = planned.own(asked.key);
      const missing = { backend: asked.backend, reason };
      return cursor === undefined
        ? missing
        : { ...missing, cursor: cursorOf(asked.key, cursor) };
    }
  );
  // Said once, by the accounts asked before the page or by the page itself; of a network closed to
  // the caller only that it was left out.
  const silent = new Map<string, Silent>();
  for (const each of [
    ...planned.silent,
    ...gathered.answers.flatMap(({ answer, asked }) =>
      missingAt(asked.backend, answer)
    ),
  ]) {
    if (!planned.leftOut.has(each.network)) {
      silent.set(`${each.backend}:${each.network}`, each);
    }
  }
  const page = {
    has_more: older !== undefined,
    unanswered: [...unanswered, ...silent.values()],
  };
  return older === undefined ? page : { ...page, older };
};

const whole = (backend: string): Asked => ({
  account: undefined,
  backend,
  key: backend,
});

/** What a key of a joined cursor asks: a backend's name, or an account's id. */
const askedBy = (key: string) =>
  key.includes(":")
    ? split(key).pipe(
        Effect.map(({ backend, native }): Asked => ({
          account: native,
          backend,
          key,
        }))
      )
    : Effect.succeed(whole(key));

/** The accounts whose network did answer: asking for one of the others would only say so again. */
const answering = <A extends { readonly network: string }>(
  accounts: readonly A[],
  missing: readonly Silent[]
) =>
  accounts.filter(
    (account) => !missing.some(({ network }) => network === account.network)
  );

/**
 * What a listing that names no account may ask for this caller. A backend with only open networks
 * is asked for everything, as for a caller nothing is closed to. One that has a closed network too
 * is asked for each open account alone: what it leaves out is then never read, so no page is cut
 * short by it and no count or cursor tells of it. A backend that does not say which networks its
 * accounts are on is not asked, and says so as unanswered.
 */
const narrowed = (given: readonly Asked[], cursor: string | undefined) =>
  Effect.gen(function* narrowing() {
    const { all, closed } = yield* reader;
    const asks: Asked[] = [];
    const unchecked: Missing[] = [];
    const silent: Silent[] = [];
    const leftOut = new Set<string>();
    const shut = (each: { readonly network: string }) => closed(each.network);
    if (all) {
      return { asks: given, leftOut, silent, unchecked };
    }
    const listed = yield* accountsSeen([
      ...new Set(given.map(({ backend }) => backend)),
    ]);
    const accountsBy = new Map(
      listed.answers.map(({ answer, backend }) => [backend, answer])
    );
    for (const asked of given) {
      const seen = accountsBy.get(asked.backend);
      const accounts = seen?.accounts;
      const kept = accounts?.filter((each) => !shut(each)) ?? [];
      const noAnswer = silentAt(asked.backend, seen?.silent);
      const missing =
        asked.account === undefined
          ? [...noAnswer, ...unconnectedAt(asked.backend, seen?.unconnected)]
          : [];
      silent.push(...missing.filter((each) => !shut(each)));
      for (const { network } of [...(accounts ?? []), ...missing].filter(
        shut
      )) {
        leftOut.add(network);
      }
      if (accounts === undefined) {
        const failed = listed.unanswered.find(
          ({ backend }) => backend === asked.backend
        );
        unchecked.push({ asked, reason: failed?.reason ?? "" });
      } else if (asked.account !== undefined) {
        if (kept.some(({ id }) => id === asked.key)) {
          asks.push(asked);
        } else if (!accounts.some(({ id }) => id === asked.key)) {
          const reason = uncheckedReason("its backend lists no such account");
          unchecked.push({ asked, reason });
        }
      } else if (![...accounts, ...missing].some(shut)) {
        asks.push(asked);
      } else if (cursor === undefined) {
        for (const { id } of answering(kept, noAnswer)) {
          asks.push(yield* askedBy(id));
        }
      } else {
        // It pages everything the backend has, the closed network's too.
        return yield* new BadId({
          id: cursor,
          reason:
            "which networks agents may read changed since it was given out: start again without it",
        });
      }
    }
    yield* note({ networks_left_out: leftOut.size });
    return { asks, leftOut, silent, unchecked };
  });

/**
 * What a listing asks: the backend an account or chat names (several named must share it, and
 * the caller was checked to may read it), else those a cursor still has more for, else every
 * running one, as far as the caller may read (`narrowed`). The input goes on without the hub's
 * cursor; each asked gets its own from `own`.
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
    const { cursor: _hubs, ...rest } = input;
    const own = (key: string): { readonly cursor?: string } => {
      const cursor = cursors?.[key];
      return cursor === undefined ? {} : { cursor };
    };
    const natives = same?.natives ?? [];
    if (same?.backend !== undefined) {
      // A cursor given out for another call holds no page of the backend named here: refuse it
      // rather than hand a backend something that is not its own.
      if (
        input.cursor !== undefined &&
        own(same.backend).cursor === undefined
      ) {
        return yield* new BadId({
          id: input.cursor,
          reason: `it holds no page of ${same.backend}`,
        });
      }
      const asks: readonly Asked[] = [whole(same.backend)];
      const unchecked: readonly Missing[] = [];
      const silent: readonly Silent[] = [];
      return {
        asks,
        leftOut: new Set<string>(),
        natives,
        own,
        rest,
        silent,
        unchecked,
      };
    }
    const given =
      cursors === undefined
        ? (yield* running).map(whole)
        : yield* Effect.all(Object.keys(cursors).map(askedBy));
    return { ...(yield* narrowed(given, input.cursor)), natives, own, rest };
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
