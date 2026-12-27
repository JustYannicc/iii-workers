// The items somebody has open. The worker has the clock for them, so that no page needs one: it reads each
// again when the answer `items::read` gave is due, through that same function and so the same kept answer,
// and tells the pages when it is another one. What it compares with is what was last given out, whoever
// asked: a change between a page's read and its observer is found, and so is one that another window's read
// brings to light.
import { createHash } from "node:crypto";

import { given as only } from "connect/service";
import { Clock, Effect, Semaphore } from "effect";
import { call, observerArgs, sayingChanges } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { tellPages } from "./announce.ts";
import type { ChangeEvent } from "./announce.ts";
import { placeIn, wants } from "./change.ts";
import type { changeArgs } from "./change.ts";
import { deskOf, holdOf } from "./desk.ts";
import type { Given, Open } from "./desk.ts";
import type { ItemsFailed, Late } from "./format.ts";
import { willPass } from "./kept.ts";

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

/** What a page is given of an item, as far as it matters here. */
interface Answer {
  readonly item: {
    readonly host: string;
    readonly id: string;
    readonly scope: string;
  };
  readonly late?: Late | undefined;
  readonly read_at: string;
  readonly refresh_after_ms: number;
}
interface Asked {
  readonly account?: string | undefined;
  readonly id: string;
}

const hashOf = (said: string) =>
  createHash("sha256").update(said).digest("base64url");
/** An answer without its times: the same item read again says the same. */
const saidIn = ({
  late: _,
  read_at: __,
  refresh_after_ms: ___,
  ...said
}: Answer) => hashOf(JSON.stringify(said));

const dueIn = ({ given, isBeingRead }: Open, now: number, stretch: number) =>
  isBeingRead
    ? []
    : [...given].filter(([, { at, wait }]) => now >= at + wait * stretch);

/** The open items of a worker with this event and what its observers may ask for. */
export const openItems = (
  event: ChangeEvent,
  args: ReturnType<typeof changeArgs>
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

  /** Remembers what was given, and tells whoever has the item open when that is news. */
  const note = (
    { account = "", id }: Asked,
    { said, source, wait }: Omit<Given, "at">,
    there?: Answer["item"]
  ) =>
    Effect.gen(function* compare() {
      const { open } = yield* deskOf;
      const key = id.toLowerCase();
      const record: Open = open.get(key) ?? {
        given: new Map(),
        isBeingRead: false,
        isOwed: false,
      };
      open.delete(key);
      open.set(key, record);
      for (const old of [...open.keys()].slice(0, open.size - REMEMBERED)) {
        open.delete(old);
      }
      const last = record.given.get(account)?.said;
      const isOther = said !== undefined && last !== undefined && said !== last;
      const isNews = isOther || (said !== undefined && record.isOwed);
      record.isOwed = said === undefined;
      if (said !== undefined) {
        for (const [other, { said: theirs }] of record.given) {
          // Told that theirs is old, or about to be: whoever still looks as that account asks again.
          if (other !== account && (isOther || theirs === undefined)) {
            record.given.delete(other);
          }
        }
      }
      const at = yield* Clock.currentTimeMillis;
      record.given.set(account, { at, said: said ?? last, source, wait });
      if (isNews) {
        yield* tell(key, there);
      }
    });

  /** A read of an item, with what came of it remembered. */
  const showing = <A extends Answer, R>(
    asked: Asked,
    read: Effect.Effect<
      { readonly answer: A; readonly source: string },
      ItemsFailed,
      R
    >
  ) =>
    read.pipe(
      Effect.tap(({ answer, source }) =>
        note(
          asked,
          {
            said: answer.late === undefined ? saidIn(answer) : undefined,
            source,
            wait: answer.refresh_after_ms,
          },
          answer.item
        )
      ),
      Effect.tapError((failure) => {
        const { code, retry_at, said, source } = failure;
        if (code === "invalid") {
          return Effect.void;
        }
        return Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) => {
            const isPassing = willPass(failure);
            const until = retry_at === undefined ? 0 : Date.parse(retry_at);
            return note(asked, {
              said: isPassing ? undefined : hashOf(`${code} ${said}`),
              source,
              // Whether a person signed in again is nothing the service is asked.
              wait:
                isPassing || code === "not_signed_in"
                  ? Math.max(USUAL, until - now)
                  : GONE,
            });
          })
        );
      }),
      Effect.map(({ answer }) => answer)
    );

  /** One look at which of them are due. Each is read by itself: one that hangs holds up no other. */
  const lookAtDue = <I extends Asked, O, E>(
    reading: FunctionSpec<I, O, E>,
    input: (asked: Asked) => I
  ) =>
    Effect.gen(function* findDue() {
      const { doors, open } = yield* deskOf;
      const observers = yield* observerArgs(event, args);
      const asked = observers.flatMap((one) =>
        (one.ids ?? []).map((id) => id.toLowerCase())
      );
      const ids = new Set([...new Set(asked)].slice(0, MOST_OPEN));
      const stretch = Math.max(1, ids.size / MOST);
      const now = yield* Clock.currentTimeMillis;
      for (const id of ids) {
        const record = open.get(id);
        if (record === undefined) {
          // Its page is about to read it. If nobody does, it is read here, to have something to compare with.
          const nothing = {
            at: now,
            said: undefined,
            source: undefined,
            wait: USUAL,
          };
          open.set(id, {
            given: new Map([["", nothing]]),
            isBeingRead: false,
            isOwed: false,
          });
          continue;
        }
        const accounts = dueIn(record, now, stretch);
        const holds = yield* Effect.all(
          accounts.map(([, { source = "" }]) => holdOf(source, true))
        );
        for (const [index, [account, last]] of accounts.entries()) {
          const until = holds[index]?.until ?? now + USUAL;
          record.given.set(account, { ...last, at: now, wait: until - now });
        }
        // The last of a limit is for what a person does.
        const free = accounts.filter((_, index) => holds[index] === undefined);
        if (free.length === 0) {
          continue;
        }
        const host = placeIn(id)?.host ?? "";
        const door = doors.get(host) ?? Semaphore.makeUnsafe(AT_ONCE);
        doors.set(host, door);
        record.isBeingRead = true;
        yield* Effect.forEach(
          free,
          ([account]) =>
            call(
              reading,
              input({ id, ...only({ account: account || undefined }) }),
              { timeout: "1 minute" }
            ).pipe(
              // What it fails with is remembered where it is read, and asked again.
              sayingChanges("Reading an open item again", { say: "kind" }),
              Effect.ignore
            ),
          { concurrency: "unbounded", discard: true }
        ).pipe(
          (reads) => door.withPermit(reads),
          Effect.ensuring(
            Effect.sync(() => {
              record.isBeingRead = false;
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
