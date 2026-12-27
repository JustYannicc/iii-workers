// The items somebody has open. The worker has the clock for them, so that no page needs one: it reads each
// again when the answer `items::read` gave is due, through that same function and so the same kept answer,
// and tells the pages when it is another one. What it compares with is what was last given out, whoever
// asked: a change between a page's read and its observer is found, and so is one that another window's read
// brings to light. It tells, too, when the service stops answering for one, and when it answers again.
import { given as only } from "connect/service";
import { Clock, Effect, Semaphore } from "effect";
import { call, observerArgs, sayingChanges } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { tellPages } from "./announce.ts";
import type { ChangeEvent } from "./announce.ts";
import { placeIn, wants } from "./change.ts";
import type { ChangeArgs, changeArgs } from "./change.ts";
import { changedAt, changedOn, deskOf } from "./desk.ts";
import type { Given, Open } from "./desk.ts";
import type { ItemsFailed } from "./format.ts";
import { Parts, willPass } from "./kept.ts";
import type { Part } from "./kept.ts";
import { compared, saidIn, whyIn } from "./said.ts";
import type { Answer } from "./said.ts";

/** How often it is looked whether one is due. That asks the service nothing. */
const EVERY = "5 seconds";
/** For one the service gave no answer for, or that nobody has read yet, in milliseconds. */
const USUAL = 60_000;
/** For one that is gone, or not shown to the account any more. */
const GONE = 15 * 60_000;
/**
 * Items that are each read at their own pace. One read can be some thirty requests (a merge request that
 * could be merged now), and a service counts them by the minute for all the account does: with more open
 * than this, each is read less often, and all of them together cost no more.
 */
const MOST = 20;
/** Items of one host that are read at once. */
const AT_ONCE = 4;
/** Items that are looked at at all, of all observers together. */
const MOST_OPEN = 200;
/** Items whose last answer is remembered, observed or not: a page reads first and observes after. */
const REMEMBERED = 2 * MOST_OPEN;

interface Asked {
  readonly account?: string | undefined;
  readonly id: string;
}
interface Shown extends Asked {
  /** A person wants it now. */
  readonly fresh?: boolean | undefined;
}

/** How an answer came about. */
interface Made {
  readonly began: number;
  /** The worker's own, and for no page. */
  readonly isOwnLook: boolean;
  readonly parts: Set<Part>;
}

/** What came of a read. */
interface Came extends Pick<Given, "isPaced" | "said" | "wait"> {
  /** The service gave no new answer to all of it, for a reason that passes by itself. */
  readonly isLate: boolean;
}

const dueIn = ({ given, isBeingRead }: Open, now: number, stretch: number) =>
  isBeingRead
    ? []
    : [...given].filter(
        ([, { at, isPaced, wait }]) =>
          now >= at + (isPaced ? wait * stretch : wait)
      );

/** An item that is due, as these accounts. */
interface Due {
  readonly accounts: ReturnType<typeof dueIn>;
  /** When it was read last. */
  readonly at: number;
  readonly host: string;
  readonly id: string;
  /** Its pages have an older answer, or none. */
  readonly isOwed: boolean;
  readonly record: Open;
}

/** The ids somebody has open, and may be looked at. */
const idsIn = (observers: readonly ChangeArgs[]) => {
  const asked = observers.flatMap(({ ids = [] }) =>
    ids.map((id) => id.toLowerCase())
  );
  return new Set([...new Set(asked)].slice(0, MOST_OPEN));
};

/**
 * The open items of a worker with this event and what its observers may ask for. `onChange` is what the
 * worker does itself about a change on a host that an item's own answer brought to light.
 */
export const openItems = <R = never>(
  event: ChangeEvent,
  args: ReturnType<typeof changeArgs>,
  onChange: (host: string) => Effect.Effect<void, never, R> = () => Effect.void
) => {
  /** Tells whoever has the item open, if anybody does. */
  const tell = (key: string, there: Answer["item"] | undefined) =>
    Effect.gen(function* tellIfWanted() {
      const asked = placeIn(key);
      // One that was moved has another id by now: who has it open knows it by the one they asked for.
      const now = there === undefined || there.id === key ? undefined : there;
      const change = {
        by: "service" as const,
        items: now === undefined ? [key] : [key, now.id],
        places: [
          ...(asked === undefined ? [] : [asked]),
          ...(now === undefined ? [] : [{ host: now.host, scope: now.scope }]),
        ],
      };
      const observers = yield* observerArgs(event, args);
      if (observers.some((one) => wants(one, change))) {
        yield* tellPages(event, change);
      }
    });

  /**
   * The answer was another one: whatever else was read there before does not know of it, such as the list
   * the item is on. Only what this answer was just made of does, unless something else changed since it was
   * asked for, such as by a write from here.
   */
  const markOld = (key: string, began: number, parts: ReadonlySet<Part>) =>
    Effect.gen(function* markOthers() {
      const host = placeIn(key)?.host ?? "";
      const before = changedAt(yield* deskOf, host);
      const from = yield* changedOn(host);
      for (const part of parts) {
        const at = part.answer?.at ?? 0;
        if (at >= began && Math.max(at, part.knows) >= before) {
          part.knows = from;
        }
      }
      yield* onChange(host);
    });

  /** Remembers what was given, and tells whoever has the item open when that is news. */
  const note = (
    { account = "", id }: Asked,
    { isLate, isPaced, said, wait }: Came,
    { began, isOwnLook, parts }: Made,
    there?: Answer["item"]
  ) =>
    Effect.gen(function* compare() {
      const { down, open } = yield* deskOf;
      const key = id.toLowerCase();
      const record: Open = open.get(key) ?? {
        given: new Map(),
        isBeingRead: false,
        looks: new Set(),
      };
      open.delete(key);
      open.set(key, record);
      for (const old of [...open.keys()].slice(0, open.size - REMEMBERED)) {
        open.delete(old);
      }
      const last = record.given.get(account);
      const { isNews, isOther, next } = compared(last, {
        isLate,
        isOwnLook,
        said,
      });
      if (!next.isOwed) {
        for (const [other, theirs] of record.given) {
          // Told that theirs is old, or about to be: whoever still looks as that account asks again.
          const isOver = theirs.said === undefined && !theirs.isOwed;
          if (other !== account && (isOther || isOver)) {
            record.given.delete(other);
          }
        }
      }
      const at = yield* Clock.currentTimeMillis;
      record.given.set(account, { ...next, at, isPaced, wait });
      const host = placeIn(key)?.host ?? "";
      if (next.isOwed) {
        down.set(host, at);
      } else {
        down.delete(host);
      }
      if (isOther) {
        yield* markOld(key, began, parts);
      }
      if (isNews) {
        yield* tell(key, there);
      }
    });

  /**
   * Whether this read is one more look at what somebody has open already, and of which no change is known.
   * That leaves the last of a limit to what a person does, such as opening it.
   */
  const isLook = ({ account = "", fresh, id }: Shown) =>
    Effect.gen(function* findOut() {
      const key = id.toLowerCase();
      const last = (yield* deskOf).open.get(key)?.given.get(account);
      return (
        fresh !== true &&
        last?.said !== undefined &&
        idsIn(yield* observerArgs(event, args)).has(key)
      );
    });

  /** A read of an item, with what came of it remembered. `read` is told whether it is only a look. */
  const showing = <A extends Answer, R2>(
    shown: Shown,
    read: (isLook: boolean) => Effect.Effect<A, ItemsFailed, R2>
  ) =>
    Effect.gen(function* show() {
      const { account = "", id } = shown;
      const record = (yield* deskOf).open.get(id.toLowerCase());
      const made: Made = {
        began: yield* Clock.currentTimeMillis,
        isOwnLook: record?.looks.delete(account) === true,
        parts: new Set<Part>(),
      };
      return yield* read(yield* isLook(shown)).pipe(
        Effect.provideService(Parts, made.parts),
        Effect.tap((answer) => {
          const isNew = answer.late === undefined;
          return note(
            shown,
            {
              isLate: !isNew,
              isPaced: isNew,
              said: saidIn(answer),
              wait: answer.refresh_after_ms,
            },
            made,
            answer.item
          );
        }),
        Effect.tapError((failure) => {
          const { code, retry_at } = failure;
          if (code === "invalid") {
            return Effect.void;
          }
          const isPassing = willPass(failure);
          // Whether a person signed in again is nothing the service is asked.
          const isSoon = isPassing || code === "not_signed_in";
          return Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) => {
              const until = retry_at === undefined ? 0 : Date.parse(retry_at);
              return note(
                shown,
                {
                  isLate: isPassing,
                  isPaced: !isSoon,
                  said: isPassing ? undefined : whyIn(failure),
                  wait: isSoon ? Math.max(USUAL, until - now) : GONE,
                },
                made
              );
            })
          );
        })
      );
    });

  /** One look at which of them are due. Each is read by itself: one that hangs holds up no other. */
  const lookAtDue = <I extends Asked, O, E>(
    reading: FunctionSpec<I, O, E>,
    input: (asked: Asked) => I
  ) =>
    Effect.gen(function* findDue() {
      const { doors, down, open } = yield* deskOf;
      const ids = idsIn(yield* observerArgs(event, args));
      const stretch = Math.max(1, ids.size / MOST);
      const now = yield* Clock.currentTimeMillis;
      const due: Due[] = [];
      for (const id of ids) {
        const record = open.get(id);
        if (record === undefined) {
          // Its page is about to read it. If nobody does, it is read here, to have something to compare with.
          const nothing = {
            at: now,
            isOwed: false,
            isPaced: true,
            said: undefined,
            showsUnsettled: false,
            wait: USUAL,
          };
          open.set(id, {
            given: new Map([["", nothing]]),
            isBeingRead: false,
            looks: new Set(),
          });
          continue;
        }
        const accounts = dueIn(record, now, stretch);
        if (accounts.length > 0) {
          due.push({
            accounts,
            at: Math.min(...accounts.map(([, { at }]) => at)),
            host: placeIn(id)?.host ?? "",
            id,
            isOwed: accounts.every(([, { isOwed }]) => isOwed),
            record,
          });
        }
      }
      // The one not asked for longest tries first: another one may never get an answer.
      for (const one of due.toSorted((a, b) => a.at - b.at)) {
        const { accounts, host, id, isOwed, record } = one;
        const downAt = down.get(host);
        if (isOwed && downAt !== undefined) {
          // While a host does not answer, one item a minute tries for all of them.
          if (now < downAt + USUAL) {
            continue;
          }
          down.set(host, now);
        }
        // Should nothing come of the read, not even a failure.
        for (const [account, last] of accounts) {
          record.given.set(account, { ...last, at: now, wait: USUAL });
        }
        const door = doors.get(host) ?? Semaphore.makeUnsafe(AT_ONCE);
        doors.set(host, door);
        record.isBeingRead = true;
        yield* Effect.forEach(
          accounts,
          ([account]) => {
            record.looks.add(account);
            return call(
              reading,
              input({ id, ...only({ account: account || undefined }) }),
              { timeout: "1 minute" }
            ).pipe(
              // What it fails with is remembered where it is read, and asked again.
              sayingChanges("Reading an open item again", { say: "kind" }),
              Effect.ignore
            );
          },
          { concurrency: "unbounded", discard: true }
        ).pipe(
          (reads) => door.withPermit(reads),
          Effect.ensuring(
            Effect.sync(() => {
              record.isBeingRead = false;
              record.looks.clear();
            })
          ),
          Effect.forkChild
        );
      }
    });

  return {
    /** The clock, for as long as the worker runs. `reading` is its items::read. */
    clock: <I extends Asked, O, E>(
      reading: FunctionSpec<I, O, E>,
      input: (asked: Asked) => I
    ) =>
      lookAtDue(reading, input).pipe(
        Effect.andThen(Effect.sleep(EVERY)),
        Effect.forever
      ),
    showing,
  };
};
