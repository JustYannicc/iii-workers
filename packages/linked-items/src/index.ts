// Reading linked items from several accounts on several hosts, within the time iii's harness
// waits: whoever hangs or refuses costs nobody else their answer.
import { Clock, Effect, Schema } from "effect";

/** iii's harness waits 25 seconds for the whole call. */
const ANSWER_WITHIN = 20_000;
/** Requests to one host under way at once. */
const AT_ONCE = 4;
const TITLE = 300;

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** A title as one line of at most 300 characters. */
export const titleLine = (title: string) => {
  const one = title.replaceAll(/\s+/gu, " ").trim();
  if (one.length <= TITLE) {
    return one;
  }
  const cut = characters.segment(one).containing(TITLE - 1);
  return `${one.slice(0, cut?.index)}…`;
};

const endOfCall = Clock.currentTimeMillis.pipe(
  Effect.map((now) => now + ANSWER_WITHIN)
);

/** `work` with its share of the time until `end`, `waiting` others coming after it. */
const inShare = <A, E, R>(
  work: () => Effect.Effect<A, E, R>,
  time: {
    readonly end: number;
    readonly late: () => E;
    readonly waiting: number;
  }
) =>
  Effect.gen(function* share() {
    const left = time.end - (yield* Clock.currentTimeMillis);
    // Work that begins now would still reach the service.
    if (left <= 0) {
      return yield* Effect.fail(time.late());
    }
    return yield* work().pipe(
      Effect.timeoutOrElse({
        duration: left / (time.waiting + 1),
        orElse: () => Effect.fail(time.late()),
      })
    );
  });

/** A failure for time that ran out, by what was waited for. */
export type Late<E> = (waitedFor: "accounts" | "answer") => E;

/** Items of one host that one request can read together. */
export interface Group<I> {
  readonly host: string;
  readonly items: readonly I[];
}

/** An item nobody was asked about. The reasons are those of iii's github worker. */
export const Refusal = Schema.Struct({
  id: Schema.String,
  message: Schema.String.annotate({ description: "What to change." }),
  reason: Schema.Literals([
    "invalid_key",
    "invalid_kind",
    "invalid_scope",
    "other_host",
  ]),
});
/** Why, without the item it is about. */
export type Why = Omit<typeof Refusal.Type, "id">;

interface Read<A, E> {
  readonly answered: boolean;
  readonly found: readonly A[];
  readonly refused: readonly E[];
  readonly unreached: readonly string[];
  readonly unread: readonly string[];
}

/**
 * What the accounts on each host know of its items, in no order, and the ids nobody knew while
 * somebody could not be asked. `unreached` are those on a host no account reaches. Fails when no
 * account answered and one was refused.
 */
export const readInTurn = <
  I extends { readonly id: string },
  A extends { readonly id: string },
  E,
  R,
  RA,
>(options: {
  /** The accounts to ask on a host, the best one first. */
  readonly accounts: Effect.Effect<(host: string) => readonly string[], E, RA>;
  /**
   * Tells what it finds as soon as it knows, and fails when it could not learn of the rest: what
   * was told stays. `false` when the account doesn't reach the host.
   */
  readonly ask: (
    account: string,
    group: Group<I>,
    tell: (found: readonly A[]) => void
  ) => Effect.Effect<boolean, E, R>;
  readonly groups: readonly Group<I>[];
  /** What the call fails with when nobody answered in time. */
  readonly late: Late<E>;
}) =>
  Effect.gen(function* readAll() {
    const { accounts, ask, groups, late } = options;
    if (groups.length === 0) {
      return { found: [], unreached: [], unread: [] };
    }
    const end = yield* endOfCall;
    const on = yield* inShare(() => accounts, {
      end,
      late: () => late("accounts"),
      waiting: 1,
    });
    const readGroup = ({ host, items }: Group<I>) =>
      Effect.gen(function* inTurn(): Effect.fn.Return<Read<A, E>, never, R> {
        const found = new Map<string, A>();
        const tell = (answers: readonly A[]) => {
          for (const answer of answers) {
            found.set(answer.id, answer);
          }
        };
        const missing = () => items.filter(({ id }) => !found.has(id));
        const refused: E[] = [];
        let answered = false;
        const there = on(host);
        for (const [place, account] of there.entries()) {
          const group = { host, items: missing() };
          if (group.items.length === 0) {
            break;
          }
          const waiting = there.length - place - 1;
          const asked = yield* Effect.result(
            inShare(() => ask(account, group, tell), {
              end,
              late: () => late("answer"),
              waiting,
            })
          );
          if (asked._tag === "Failure") {
            refused.push(asked.failure);
          } else if (asked.success) {
            answered = true;
          }
        }
        return {
          answered: answered || found.size > 0,
          found: [...found.values()],
          refused,
          unreached:
            answered || found.size > 0 || refused.length > 0
              ? []
              : items.map(({ id }) => id),
          unread: refused.length > 0 ? missing().map(({ id }) => id) : [],
        };
      });
    const hosts = Map.groupBy(groups, ({ host }) => host);
    const read = (yield* Effect.forEach(
      hosts.values(),
      (own) => Effect.forEach(own, readGroup, { concurrency: AT_ONCE }),
      { concurrency: "unbounded" }
    )).flat();
    const [first] = read.flatMap(({ refused }) => refused);
    if (first !== undefined && !read.some(({ answered }) => answered)) {
      return yield* Effect.fail(first);
    }
    return {
      found: read.flatMap(({ found }) => found),
      unreached: read.flatMap(({ unreached }) => unreached),
      unread: read.flatMap(({ unread }) => unread),
    };
  });

/** The same in the order the items were asked for, each id once; `refused` says why by id. */
export const inOrder = <A extends { readonly id: string }>(
  items: readonly { readonly id: string }[],
  read: { readonly found: readonly A[]; readonly unread: readonly string[] },
  refused: ReadonlyMap<string, Why> = new Map()
) => {
  const found = new Map(read.found.map((answer) => [answer.id, answer]));
  const unread = new Set(read.unread);
  const ids = [...new Set(items.map(({ id }) => id))];
  return {
    items: ids.flatMap((id) => found.get(id) ?? []),
    refused: ids.flatMap((id): (typeof Refusal.Type)[] => {
      const why = refused.get(id);
      return why === undefined || found.has(id) || unread.has(id)
        ? []
        : [{ id, ...why }];
    }),
    unread: ids.filter((id) => unread.has(id) && !found.has(id)),
  };
};

/** The first account's answer; `undefined` without an account, and the refusal without an answer. */
export const firstAnswer = <A, E, R, RA>(options: {
  readonly accounts: Effect.Effect<readonly string[], E, RA>;
  readonly ask: (account: string) => Effect.Effect<A, E, R>;
  readonly late: Late<E>;
}) =>
  Effect.gen(function* first() {
    const { ask, late } = options;
    const end = yield* endOfCall;
    const accounts = yield* inShare(() => options.accounts, {
      end,
      late: () => late("accounts"),
      waiting: 1,
    });
    const refused: E[] = [];
    for (const [place, account] of accounts.entries()) {
      const waiting = accounts.length - place - 1;
      const asked = yield* Effect.result(
        inShare(() => ask(account), {
          end,
          late: () => late("answer"),
          waiting,
        })
      );
      if (asked._tag === "Success") {
        return asked.success;
      }
      refused.push(asked.failure);
    }
    const [reason] = refused;
    return reason === undefined ? undefined : yield* Effect.fail(reason);
  });
