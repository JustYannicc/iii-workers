/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What was changed from a page of iii's console, kept by the worker itself across restarts, so that a
// person can look at what was changed. Never what was written. It also counts, so that nothing makes
// many small changes in a row without an approval.
import { Clock, Effect, Schema } from "effect";
import type { IIIWorker } from "iii-effect";
import { privateState } from "iii-effect/private-state";

import { ChangeRefused, Clicked } from "./click.ts";

const MINUTE = 60_000;
/** More than this many small changes within ten minutes, and for an hour a click is not enough. */
export const MOST_SMALL = 20;
const WITHIN = 10 * MINUTE;
const HELD = 60 * MINUTE;
/** How many are kept; the oldest go first. */
const MOST_KEPT = 200;
/** Two clicks at once write one after the other. */
const TRIES = 8;

const { at: _at, ...fields } = Clicked.fields;
const Entry = Schema.Struct({
  ...fields,
  at: Schema.Int,
  isSmall: Schema.Boolean,
  n: Schema.Int,
});
type Entry = typeof Entry.Type;
const Kept = Schema.Struct({
  entries: Schema.Array(Entry),
  held_until: Schema.Int,
  next: Schema.Int,
});
type Kept = typeof Kept.Type;
const NONE: Kept = { entries: [], held_until: 0, next: 1 };
const KEY = "made";

const notKept = () =>
  new ChangeRefused({
    code: "unavailable",
    said: "What is changed from the console is written down first, and that did not work just now. Nothing was changed.",
  });
const held = (until: number) =>
  new ChangeRefused({
    code: "needs_approval",
    said: `More than ${MOST_SMALL} changes were made from the console within ten minutes, so until ${new Date(until).toISOString()} each needs your approval. If you did not make them, look at what was changed. Nothing was changed by this one.`,
  });

/** What a click is written down with, before anything is changed. */
export type Made = Pick<
  Entry,
  "account" | "do" | "id" | "isSmall" | "label" | "scope"
>;

/** The record of `worker`, its own name, in iii's state worker, where nobody else can write. */
export const clicksOf = (worker: string) => {
  const scope = `${worker}.clicks`;
  const kept = privateState(worker, [scope], { timeout: "10 seconds" }).scope(
    scope,
    Kept
  );
  /** Writes what `change` makes of the record, once more while somebody else wrote in between. */
  const write = <A>(
    change: (now: Kept) => { readonly answer: A; readonly kept: Kept }
  ): Effect.Effect<A, ChangeRefused, IIIWorker> =>
    Effect.gen(function* tryWrite() {
      for (let tries = 0; tries < TRIES; tries += 1) {
        const now = yield* kept.get(KEY);
        const { answer, kept: after } = change(now ?? NONE);
        if (yield* kept.swap(KEY, after, now ?? undefined)) {
          return answer;
        }
      }
      return yield* notKept();
    }).pipe(
      Effect.mapError((failure) =>
        failure instanceof ChangeRefused ? failure : notKept()
      )
    );
  return {
    /** Writes it down as sent, or refuses it. Answers its number. */
    begin: (made: Made) =>
      Effect.gen(function* writeDown() {
        const at = yield* Clock.currentTimeMillis;
        const { n, until } = yield* write((now) => {
          const recent = now.entries.filter(
            (one) => one.isSmall && one.at > at - WITHIN
          ).length;
          const isHeld =
            made.isSmall && (now.held_until > at || recent >= MOST_SMALL);
          if (isHeld) {
            const held_until = now.held_until > at ? now.held_until : at + HELD;
            return {
              answer: { n: 0, until: held_until },
              kept: { ...now, held_until },
            };
          }
          const entry: Entry = { ...made, at, became: "sent", n: now.next };
          return {
            answer: { n: now.next, until: 0 },
            kept: {
              ...now,
              entries: [...now.entries, entry].slice(-MOST_KEPT),
              next: now.next + 1,
            },
          };
        });
        return until > 0 ? yield* held(until) : n;
      }),
    /** Writes down how it went. It was made or not by now: a record that fails changes nothing. */
    end: (n: number, became: Entry["became"]) =>
      write((now) => ({
        answer: undefined,
        kept: {
          ...now,
          entries: now.entries.map((one) =>
            one.n === n ? { ...one, became } : one
          ),
        },
      })).pipe(Effect.ignore),
    /** For a page, the newest first. */
    list: Effect.gen(function* readAll() {
      const at = yield* Clock.currentTimeMillis;
      const { entries, held_until } = (yield* kept.get(KEY)) ?? NONE;
      return {
        clicks: entries
          .toReversed()
          .map(({ at: when, isSmall: _isSmall, n: _n, ...one }): Clicked => ({
            ...one,
            at: new Date(when).toISOString(),
          })),
        ...(held_until > at && {
          held_until: new Date(held_until).toISOString(),
        }),
      };
    }),
  };
};
export type Clicks = ReturnType<typeof clicksOf>;

/**
 * A line that a bot may take for a command: it begins with a slash, a dollar sign or an exclamation mark and
 * a word, as most of them read it, blanks before it or not, or with the name one of them goes by. A
 * number, as in !12, is none.
 */
const COMMAND = /^[\t\p{Zs}>*-]*(?:[/$!]\p{L}|bors\b)/imu;
export const mayCommand = (text: string) => COMMAND.test(text);
