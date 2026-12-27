// What this writer remembers of the records it has read itself, and the one
// door to their store. A mark is a keyed hash of the sealed record, the values
// the secrets worker showed for it, and when. Never a record or a key. It only
// saves asking the store again; every use still checks the lease, the journal,
// the grant and the record's metadata.
import { createHmac } from "node:crypto";

import { Clock, Effect, Fiber, Option, Schema, Semaphore } from "effect";
import { constUndefined } from "effect/Function";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

const second = 1_000_000_000n;
const minute = 60n * second;
/** A record is read again once its mark is this old. */
export const roundNanos = 45n * minute;
/** How long a mark holds when that read does not succeed. */
export const heldNanos = 60n * minute;
// A daily limit lasts up to 24 hours, and the round before it up to one more.
/** The same, only while the store itself says it is over its limit. */
export const limitedNanos = 25n * 60n * minute;
const lookNanos = 15n * second;
/** How long the store's worker has to say how the store is. 1Password's gives
 * up on an address that swallows everything after ten and a half seconds. */
export const answerMs = 15_000;
// How long a change waits for that. Then what is known already has to do.
const patienceMs = 2000;
// How long an ok after an outage proves little while no read is answered:
// 1Password's worker says so for ten minutes from the vault it remembers.
const returnNanos = 11n * minute;
const longestLookNanos = 5n * minute;
/** How long the store's worker has to go on not understanding its refusal until
 * that counts as one. It may repeat an answer for five minutes, so by then the
 * store has said it twice. A read that works counts for as long against it. */
export const doubtNanos = 10n * minute;
// Meanwhile one read of each record is tried, a minute apart. Then, and once
// closed for it, one read this often.
const trialNanos = 5n * minute;
const steadyNanos = 10n * minute;
const firstWaitNanos = 5n * second;
const longestWaitNanos = 15n * minute;
// The same while an ok after an outage waits for a read to prove it.
const returnWaitNanos = minute;
// Retries of all records together: at most 960 a day once the first are used.
const retryNanos = 90n * second;

/** The slot's record could not be read, and no mark can vouch for the one
 * named. `replaced`: `secrets` shows that the slot holds another record now, so
 * a live answer has to end. `intact`: it is still the slot's as far as
 * `secrets` shows, so nothing is known against it. */
export class RecordUnread extends Schema.TaggedError<RecordUnread>()(
  "RecordUnread",
  {
    replaced: Schema.Boolean,
    intact: Schema.Boolean,
  }
) {}

/** limited: over its request limit. refused: it answered, and said no.
 * not_understood: it answered, and its worker does not know what that means.
 * not_understood_limited: that closed the pool, and now it is over its limit.
 * read_only: it answers reads and refused the last write. */
export type StoreState =
  | "ok"
  | "limited"
  | "not_understood"
  | "not_understood_limited"
  | "read_only"
  | "refused"
  | "unreachable";

const backendStatus = (backend: string) =>
  defineFunction({
    id: `${backend}::status`,
    description: "Whether the store behind the vault's records answers.",
    input: Schema.Struct({}),
    output: Schema.Struct({ reason: Schema.String }),
  });

type Word = Exclude<StoreState, "not_understood_limited" | "read_only">;
/** What the store's worker says when the store is away or turns the pool down.
 * Its other words mean that the worker itself is not set up. */
const outages = new Set([
  "auth_failed",
  "connect_server_unreachable",
  "not_understood",
  "permission_denied",
  "rate_limited",
  "unreachable",
  "vault_not_found",
]);
const wordOf = (reason: string): Word => {
  switch (reason) {
    case "ok": {
      return "ok";
    }
    case "rate_limited": {
      return "limited";
    }
    case "not_understood": {
      return "not_understood";
    }
    case "unreachable":
    case "connect_server_unreachable": {
      return "unreachable";
    }
    default: {
      return "refused";
    }
  }
};

/** Keyed apart from the socket's bearer key and the journal's claim digest. */
export const markWith = (key: string) => {
  const derived = createHmac("sha256", Buffer.from(key, "hex"))
    .update("pool-record-mark")
    .digest();
  return (value: string) =>
    createHmac("sha256", derived).update(value).digest("hex");
};

/** An administrator's empty marker, a record a slot can hold, or neither. */
export type RecordKind = "marker" | "record" | "other";
interface Mark {
  readonly digest: string;
  readonly kind: RecordKind;
  readonly stamp: string;
  readonly at: bigint;
  /** The wall clock as well: the other one may stand still with the host. */
  readonly wall: number;
}
interface Pause {
  /** When the last try failed. */
  readonly at: bigint;
  readonly stamp: string | undefined;
  readonly until: bigint;
  readonly wait: bigint;
}
interface Store {
  readonly word: Word;
  /** The store's worker said so itself, rather than saying nothing. */
  readonly sure: boolean;
  readonly at: bigint;
  /** While it is not ok, when to look again. */
  readonly next: bigint;
  /** How far apart the last looks at a store that was not ok were. */
  readonly wait: bigint;
  readonly okSince: bigint;
}

/** What `secrets` shows of a record. The first word stands for its value. */
export const stampOf = (
  fingerprint: string,
  created: string,
  updated: string
) => `${fingerprint} ${created} ${updated}`;
const valueOf = (stamp: string) => stamp.split(" ", 1)[0];

/** What is known of the store. `refused` outlasts silence and other troubles:
 * only the store's own ok, or a read it answers, ends it. `silent`: its worker
 * says nothing, and tries failed. */
export type StoreCase =
  | "fine"
  | "limited"
  | "not_understood"
  | "refused"
  | "silent"
  | "unknown"
  | "unreachable";

/** Everything the pool does differently for the store's state. The tests of
 * vault-store-table.test.ts hold each answer. */
const answers: Record<
  StoreCase,
  {
    /** How long a mark vouches for its record, for requests, live answers and
     * readiness alike. */
    readonly vouches: bigint;
    /** Whether a record that is due is read. */
    readonly reads: boolean;
    /** Whether a renewal or a sign-in is started. A sign-out always is. */
    readonly changes: boolean;
  }
> = {
  fine: { vouches: heldNanos, reads: true, changes: true },
  unknown: { vouches: heldNanos, reads: true, changes: true },
  silent: { vouches: heldNanos, reads: true, changes: true },
  unreachable: { vouches: heldNanos, reads: false, changes: false },
  // For ten minutes. Then it counts as refused.
  not_understood: { vouches: heldNanos, reads: false, changes: false },
  limited: { vouches: limitedNanos, reads: false, changes: false },
  refused: { vouches: 0n, reads: false, changes: false },
};

const shorter = (a: bigint, b: bigint) => (a < b ? a : b);

/** Leave to try again, shared by all records, so that a store that refuses
 * everything is asked no more often however many records there are. */
const retryBudget = (burst: number) => {
  let left = burst;
  let filled: bigint | undefined;
  return {
    take(now: bigint) {
      filled ??= now;
      const earned = (now - filled) / retryNanos;
      left = Math.min(burst, left + Number(earned));
      filled += earned * retryNanos;
      if (left < 1) {
        return false;
      }
      left -= 1;
      return true;
    },
    /** A retry succeeded: the store answers again, so let the others try. */
    refill() {
      left = burst;
    },
  };
};

export const recordMarks = (
  key: string,
  backend: string,
  records: number,
  onState?: (state: StoreState) => void
) => {
  const digest = markWith(key);
  const status = backendStatus(backend);
  const marks = new Map<string, Mark>();
  const pauses = new Map<string, Pause>();
  const turns = new Map<string, Semaphore.Semaphore>();
  // Records that are being read beside their callers. Such a read can end after
  // one that began later. `judged`: when the latest that said anything began.
  const beside = new Set<string>();
  const judged = new Map<string, bigint>();
  const overtaken = (name: string, at: bigint) => {
    if ((judged.get(name) ?? at) > at) {
      return true;
    }
    judged.set(name, at);
    return false;
  };
  const retries = retryBudget(2 * records);
  const asking = Semaphore.makeUnsafe(1);
  let store: Store | undefined;
  // The outage its worker spoke of last, until a read begun since is answered.
  // One missed answer keeps it. `back`: when the worker first said ok again.
  let outage:
    | { readonly at: bigint; readonly missed: boolean; readonly back?: bigint }
    | undefined;
  // How many of its worker's answers in a row did not come.
  let unheard = 0;
  // Since when its worker is being asked.
  let asked: bigint | undefined;
  // When the store last refused a write, until it takes one.
  let writesRefused: bigint | undefined;
  // When the store last said that the pool has no access. Silence or another
  // trouble since then does not give it back: only its own ok, or a read begun
  // later that it answered, does. `word`: what an operator reads of it.
  let revoked:
    | { readonly at: bigint; readonly word: "not_understood" | "refused" }
    | undefined;
  // Since when its worker does not understand its answers, which reads were tried
  // because of that and when, the latest last, and whether one failed. The
  // store's own ok or a read that works ends it, and so does a refusal in plain
  // words. A limit does as long as the pool is open.
  let doubt:
    | {
        readonly since: bigint;
        readonly tried: Map<string, { readonly at: bigint; asked: bigint }>;
        failed?: boolean;
      }
    | undefined;
  // When a read last worked although the worker understood nothing.
  let outweighed: bigint | undefined;

  const caseNow = (): StoreCase => {
    if (revoked !== undefined) {
      return "refused";
    }
    if (store === undefined) {
      return "unknown";
    }
    if (store.word === "unreachable" && !store.sure) {
      return "silent";
    }
    return store.word === "ok" ? "fine" : store.word;
  };
  // What an operator reads of it.
  const tell = () => {
    const known = caseNow();
    if (revoked !== undefined) {
      const { word } = revoked;
      onState?.(
        word === "not_understood" && store?.word === "limited"
          ? "not_understood_limited"
          : word
      );
    } else if (known === "silent") {
      onState?.("unreachable");
    } else if (known === "fine" || known === "unknown") {
      onState?.(writesRefused === undefined ? "ok" : "read_only");
    } else {
      onState?.(known);
    }
  };
  /** Whether the pool still has access, by the store's word. */
  const judge = (word: Word, sure: boolean, at: bigint) => {
    if (word === "refused") {
      revoked = { at, word };
      doubt = undefined;
    } else if (word === "ok" && sure) {
      revoked = undefined;
      doubt = undefined;
    } else if (word === "limited") {
      // The ten minutes start again after it. It opens nothing that is closed:
      // 1Password counts a day's requests for all service accounts together, so
      // a limit does not show that it still knows this pool's token.
      doubt = revoked === undefined ? undefined : doubt;
    } else if (
      word === "not_understood" &&
      doubt?.failed === true &&
      at - doubt.since >= doubtNanos
    ) {
      revoked ??= { at, word };
    }
  };
  const settle = (word: Word, sure: boolean, at: bigint) => {
    const before = store;
    const recovered =
      word === "ok" && before !== undefined && before.word !== "ok";
    // Only ten good minutes in a row forget how long the last trouble's looks
    // were apart, so a store that comes and goes is not asked without end.
    const steady =
      before === undefined ||
      (before.word === "ok" && at - before.okSince >= steadyNanos);
    const last = steady ? 0n : before.wait;
    const wait =
      word === "ok" ? last : shorter(last * 2n || lookNanos, longestLookNanos);
    // One look without an answer at a limit is most often just that.
    const soon =
      before?.word === "limited" &&
      (word === "unreachable" || word === "not_understood");
    store = {
      word,
      sure,
      at,
      wait,
      next: at + (soon ? lookNanos : wait),
      okSince: before?.word === "ok" ? before.okSince : at,
    };
    judge(word, sure, at);
    if (recovered) {
      // It is back: nobody has to sit out a pause. Each still pays for its
      // retry, so a store that only looks better is not asked without end.
      for (const [name, pause] of pauses) {
        pauses.set(name, { ...pause, until: at });
      }
    }
    tell();
  };
  const failedLately = (pause: Pause | undefined, now: bigint) =>
    pause !== undefined && now - pause.at < longestWaitNanos;
  // Tells an outage from a record or two that have a trouble of their own,
  // where the store's worker says nothing: a quarter of the pool, and at least
  // two tries, failed within the longest pause.
  const failing = (now: bigint) =>
    [...pauses.values()].filter((pause) => failedLately(pause, now)).length >=
    Math.max(2, records / 4);

  const rules = () => answers[caseNow()];
  /** What an answer means that the store's worker did not understand. */
  const doubted = (at: bigint): Word => {
    if (outweighed !== undefined && at - outweighed < doubtNanos) {
      return "ok";
    }
    doubt ??= { since: at, tried: new Map() };
    return "not_understood";
  };
  // Each record gets its turn before one is tried again: some can have a trouble
  // of their own. One that nobody asks for any more holds up no other.
  const trialDue = (name: string, now: bigint) => {
    if (doubt === undefined || store?.word !== "not_understood") {
      return false;
    }
    const { tried } = doubt;
    const own = tried.get(name);
    if (own !== undefined) {
      own.asked = now;
    }
    const last = [...tried.values()].at(-1);
    if (last === undefined || own === undefined) {
      return last === undefined || now - last.at >= minute;
    }
    const next = [...tried.values()].find(
      ({ asked: wanted }) => now - wanted < trialNanos
    );
    return next === own && now - last.at >= trialNanos;
  };
  // Once its worker has gone silent, a read is the only way to learn that a
  // store which took the access away gave it back.
  const mayRead = () =>
    rules().reads || (revoked !== undefined && store?.sure !== true);

  /** What the word of the store's worker says of an outage. `well`: it is taken
   * for ok, which can be so although the worker understood nothing. */
  const noteOutage = (reason: string, well: boolean, at: bigint) => {
    if (outages.has(reason)) {
      // A read worked lately. If they fail again, it is still the store.
      outage = {
        at,
        missed: false,
        ...(well && { back: outage?.back ?? at }),
      };
    } else {
      outage =
        well && outage
          ? { at: outage.at, missed: false, back: outage.back ?? at }
          : undefined;
    }
  };

  /** The store's state as its own worker tells it, learned after `since`.
   * While it is not ok it is asked ever less often, up to five minutes. */
  const lookSince = (since: bigint): Effect.Effect<Word, never, IIIWorker> =>
    Effect.gen(function* askStore() {
      const at = yield* Clock.monotonicTimeNanos;
      if (
        store !== undefined &&
        (store.at > since || (store.word !== "ok" && at < store.next))
      ) {
        return store.word;
      }
      asked = at;
      const reason = yield* call(status, {}, { timeout: answerMs }).pipe(
        Effect.map((answer) => answer.reason),
        Effect.orElseSucceed(constUndefined),
        Effect.ensuring(
          Effect.sync(() => {
            asked = undefined;
          })
        )
      );
      unheard = reason === undefined ? unheard + 1 : 0;
      if (reason !== undefined) {
        const said = wordOf(reason);
        const word = said === "not_understood" ? doubted(at) : said;
        noteOutage(reason, word === "ok", at);
        settle(word, word === said, at);
        return word;
      }
      outage =
        outage?.missed === false ? { ...outage, missed: true } : undefined;
      // Nothing was said. That neither closes the store nor earns a limit's
      // longer bound: reads go on at their own pace and tell the rest.
      const word =
        failing(at) || (store?.word ?? "ok") !== "ok" ? "unreachable" : "ok";
      settle(word, false, at);
      return word;
    }).pipe(asking.withPermits(1));

  /** The same beside the caller, who waits for it no longer than `ms`. The look
   * goes on without them, so a slow answer still counts for the next. Answers
   * whether it ended in time. */
  const lookFor = (since: bigint, ms: number) =>
    Effect.gen(function* lookBeside() {
      // Nobody else waits for one that has taken that long already.
      const now = yield* Clock.monotonicTimeNanos;
      if (asked !== undefined && now - asked >= BigInt(ms) * 1_000_000n) {
        return false;
      }
      const looking = yield* Effect.forkDetach(lookSince(since), {
        startImmediately: true,
      });
      return Option.isSome(
        yield* Fiber.join(looking).pipe(Effect.timeoutOption(ms))
      );
    });

  /** Leave to ask the store for one thing, `subject`, as `stamp` shows it now.
   * None while the store says no, or while the last try's pause runs. The
   * answer must be told how the try ended, whatever ended it. `forced` is for
   * a step already under way, or one a person waits for. `trial`: one that may
   * show that the store is well although its worker understands nothing. */
  const begin = (
    subject: string,
    stamp: string | undefined,
    forced = false,
    trial = false
  ) =>
    Effect.gen(function* takeLeave() {
      const now = yield* Clock.monotonicTimeNanos;
      const trying = trial && trialDue(subject, now) ? doubt : undefined;
      const last = pauses.get(subject);
      const again = last !== undefined && last.stamp === stamp;
      const free = forced || !again;
      if (
        !(forced || trying !== undefined || mayRead()) ||
        (!free && (now < last.until || !retries.take(now)))
      ) {
        return;
      }
      if (trying !== undefined) {
        trying.tried.delete(subject);
        trying.tried.set(subject, { at: now, asked: now });
      }
      return (good: boolean) =>
        Effect.gen(function* ended() {
          if (trying !== undefined && !good) {
            trying.failed = true;
          }
          if (good) {
            pauses.delete(subject);
            if (!free) {
              retries.refill();
            }
            return;
          }
          const end = yield* Clock.monotonicTimeNanos;
          // Not while its worker still understands nothing: that is no return.
          const returning =
            outage?.back !== undefined &&
            (store?.sure === true ||
              outweighed === undefined ||
              end - outweighed >= doubtNanos);
          const longest = returning ? returnWaitNanos : longestWaitNanos;
          const wait = again
            ? shorter(last.wait * 2n, longest)
            : firstWaitNanos;
          pauses.set(subject, { at: end, stamp, until: end + wait, wait });
        });
    });

  const youngerThan = (
    name: string,
    stamp: string | undefined,
    bound: () => bigint
  ) =>
    Effect.all([Clock.monotonicTimeNanos, Clock.currentTimeMillis]).pipe(
      Effect.map(([now, wall]) => {
        const mark = marks.get(name);
        // Without a stamp there is nothing to compare, and a store that takes
        // the access away takes every mark's word with it.
        return mark !== undefined &&
          stamp !== undefined &&
          mark.stamp === stamp &&
          now - mark.at < bound() &&
          BigInt(Math.floor(wall - mark.wall)) * 1_000_000n < bound()
          ? mark
          : undefined;
      })
    );

  return {
    digest,
    begin,
    /** The same for reading a record. */
    beginRead: (name: string, stamp: string | undefined) =>
      begin(name, stamp, false, true),
    lookFor,
    /** Whether the store is well after `since`, as far as anybody can say. */
    wellSince: (since: bigint) =>
      Effect.gen(function* askWhy() {
        const heard = yield* lookFor(since, patienceMs);
        const now = yield* Clock.monotonicTimeNanos;
        return (store?.word ?? "ok") === "ok" && (heard || !failing(now));
      }),
    /** Whether the store itself says it is over its limit, by the last look.
     * A pool whose access was taken away is not merely limited. */
    limited: () => caseNow() === "limited",
    /** Whether the store is away or turns the pool down, by its worker's word.
     * At its limit that stands until the worker says another: a read answered
     * meanwhile that proves nothing opens no account yet. */
    away: Clock.monotonicTimeNanos.pipe(
      Effect.map(
        (now) =>
          caseNow() === "limited" ||
          (outage !== undefined &&
            (outage.back === undefined || now - outage.back < returnNanos))
      )
    ),
    /** Whether the store refused the last write, although its worker says that
     * it is well, and took none since. A due renewal is tried again within a
     * quarter of an hour, and a waiting second write within 40 minutes, so an
     * older refusal is not what stops them. */
    refusesWrites: Clock.monotonicTimeNanos.pipe(
      Effect.map(
        (now) =>
          writesRefused !== undefined &&
          now - writesRefused < 3n * longestWaitNanos &&
          unheard < 2
      )
    ),
    /** Asks for the store's own word once the last one is 15 seconds old.
     * Nobody waits for it: until it is here, the last one counts. */
    refresh: Clock.monotonicTimeNanos.pipe(
      Effect.flatMap((now) =>
        Effect.forkDetach(lookSince(now - lookNanos), {
          startImmediately: true,
        })
      ),
      Effect.asVoid
    ),
    /** Whether a change may be started: not while the store says no, and for
     * a renewal not while its last refused try, on the record as `stampNow`
     * still shows it, rests. */
    mayChange: <E, R>(
      renewal: string | undefined,
      stampNow: Effect.Effect<string | undefined, E, R>
    ) =>
      Effect.gen(function* checkChange() {
        if (!rules().changes) {
          const at = yield* Clock.monotonicTimeNanos;
          yield* lookFor(at - lookNanos, patienceMs);
        }
        if (!rules().changes) {
          return false;
        }
        const last = renewal === undefined ? undefined : pauses.get(renewal);
        const now = yield* Clock.monotonicTimeNanos;
        return (
          last === undefined ||
          now >= last.until ||
          last.stamp !== (yield* stampNow)
        );
      }),
    /** The mark of a read young enough, while `secrets` shows no change. None
     * is while a read has to be tried. */
    fresh: (name: string, stamp: string | undefined) =>
      Effect.gen(function* freshMark() {
        if (trialDue(name, yield* Clock.monotonicTimeNanos)) {
          return;
        }
        return yield* youngerThan(name, stamp, () =>
          shorter(roundNanos, rules().vouches)
        );
      }),
    /** The same for a record that is due: while it is read beside, and after a
     * read that did not succeed. */
    held: (name: string, stamp: string | undefined) =>
      youngerThan(name, stamp, () => rules().vouches),
    /** Whether the record named is the one this writer read last, whatever
     * became of it since. */
    names: (name: string, known: string | undefined) =>
      known !== undefined && marks.get(name)?.digest === known,
    /** Whether the record named is the one this writer read last and `secrets`
     * still shows, only that no mark may vouch for it now. */
    matches(name: string, known: string | undefined, stamp: string) {
      const mark = marks.get(name);
      return mark?.digest === known && mark?.stamp === stamp;
    },
    /** Whether the renewal `subject` could not be stored now: the store is not
     * ok by its own word, or, where it says nothing, by this renewal's last try
     * or by many others lately. Or it refused a write a short while ago and
     * took none since. All of it counts for a quarter of an hour only: a busy
     * account's claim gets to show that the store is well only after its cut. */
    takesNoWrites: (subject: string) =>
      Effect.gen(function* checkWrites() {
        const now = yield* Clock.monotonicTimeNanos;
        const heard = yield* lookFor(now - lookNanos, patienceMs);
        return (
          !rules().changes ||
          ((!heard || store?.sure !== true) &&
            (failing(now) || failedLately(pauses.get(subject), now))) ||
          (writesRefused !== undefined &&
            now - writesRefused < longestWaitNanos)
        );
      }),
    /** Whether the record named is one this writer read, and `secrets` now
     * shows another value. The same value stored again is not another. */
    replaced(name: string, known: string | undefined, stamp: string) {
      const mark = marks.get(name);
      return (
        mark !== undefined &&
        mark.digest === known &&
        valueOf(mark.stamp) !== valueOf(stamp)
      );
    },
    confirm(
      name: string,
      record: { readonly value: string; readonly kind: RecordKind },
      stamp: string,
      at: bigint,
      wall: number
    ) {
      // A read that began before the store took the access away proves nothing.
      if (revoked !== undefined && revoked.at >= at) {
        return;
      }
      revoked = undefined;
      // Even one that was overtaken shows that the store answers.
      if (!overtaken(name, at)) {
        const { kind, value } = record;
        marks.set(name, { digest: digest(value), kind, stamp, at, wall });
      }
      if (store === undefined || (store.word !== "ok" && store.at < at)) {
        settle("ok", false, at);
      }
    },
    /** A read begun at `at` brought something, whatever it holds: the store is
     * back, and what is wrong now is not its outage. Not so while such a read
     * outweighs what its worker does not understand: that can return. */
    answered(at: bigint) {
      const outweighs =
        outweighed !== undefined && at - outweighed < doubtNanos;
      if (outage !== undefined && outage.at <= at && !outweighs) {
        outage = undefined;
      }
      // Whatever its worker did not understand, the pool still has access. What
      // that was may come back, so the store stays a cause for a while.
      if (doubt !== undefined && (revoked?.at ?? doubt.since) < at) {
        doubt = undefined;
        revoked = undefined;
        outweighed = at;
        outage = { at, missed: false, back: at };
        if (store?.word === "not_understood" && store.at < at) {
          settle("ok", false, at);
        }
      }
    },
    /** Before a write is sent, and whenever a read proves nothing. The answer
     * puts the mark back, for a write that is known not to have happened. A
     * read begun at `since` says nothing against what a later one found. */
    drop(name: string, since?: bigint) {
      if (since !== undefined && overtaken(name, since)) {
        return constUndefined;
      }
      const mark = marks.get(name);
      marks.delete(name);
      return () => {
        // Not if a later read has found something against the record.
        const found = judged.get(name) ?? 0n;
        if (mark && !marks.has(name) && found <= mark.at) {
          marks.set(name, mark);
        }
      };
    },
    /** Whether the store took the last write. While it answers reads, a limit
     * on writes alone shows nowhere else. */
    /** `known`: the store is well as far as anybody can say, so the refusal is
     * about the write. Without that it only goes on with one from before. */
    wrote: (accepted: boolean, known = true) =>
      Effect.gen(function* noteWrite() {
        const before = writesRefused;
        if (!accepted && !known && before === undefined) {
          return;
        }
        writesRefused = accepted ? undefined : yield* Clock.monotonicTimeNanos;
        if ((before === undefined) !== accepted) {
          tell();
        }
      }),
    /** Reads a due record while its last read still counts, so nobody waits for
     * the store. One such read of a record at a time. It takes no turn: whoever
     * needs the record itself, a replaced one for example, does not wait. */
    readBeside: <E, R>(name: string, read: Effect.Effect<unknown, E, R>) =>
      Effect.suspend(() => {
        if (beside.has(name)) {
          return Effect.void;
        }
        beside.add(name);
        return Effect.forkDetach(
          read.pipe(
            // `begin` was told how it ended, and the next caller asks for more.
            Effect.ignore,
            Effect.ensuring(
              Effect.sync(() => {
                beside.delete(name);
              })
            )
          ),
          { startImmediately: true }
        ).pipe(Effect.asVoid);
      }),
    /** One full read of a record at a time: whoever waited finds its mark. */
    turn: (name: string) => {
      const turn = turns.get(name) ?? Semaphore.makeUnsafe(1);
      turns.set(name, turn);
      return turn.withPermits(1);
    },
  };
};
export type RecordMarks = ReturnType<typeof recordMarks>;
