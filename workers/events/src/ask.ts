// A search as it was asked, turned into what the store checks, or into why it cannot be answered.
import { Effect } from "effect";

import { InvalidSearch } from "./contracts.ts";
import type { search } from "./contracts.ts";
import { markOf, readCursor } from "./cursor.ts";
import { MAX_TIME } from "./db.ts";
import type { Condition } from "./match.ts";
import { iso, parseWhen } from "./when.ts";

export type Asked = (typeof search.input.Type)["where"] extends
  | (infer Where)
  | undefined
  ? Where extends readonly (infer One)[]
    ? One
    : never
  : never;

export const invalid = (reason: string) =>
  Effect.fail(new InvalidSearch({ reason }));

// Each operator of an asked condition as the condition the store checks, or why it cannot be.
const valueConditions = (
  { contains, equals, field }: Asked,
  where: string
): Effect.Effect<Condition[], InvalidSearch> => {
  if (equals === "" || contains === "") {
    return invalid(
      `${where}: ${equals === "" ? "equals" : "contains"} is empty`
    );
  }
  const named = field === undefined ? {} : { field };
  return Effect.succeed([
    ...(equals === undefined
      ? []
      : [
          {
            kind: "equals" as const,
            value: typeof equals === "boolean" ? String(equals) : equals,
            ...named,
          },
        ]),
    ...(contains === undefined
      ? []
      : [{ kind: "contains" as const, text: contains, ...named }]),
  ]);
};

const fieldConditions = (
  { atLeast, atMost, exists, field }: Asked,
  where: string
): Effect.Effect<Condition[], InvalidSearch> => {
  const ranged = atLeast !== undefined || atMost !== undefined;
  if (!ranged && exists === undefined) {
    return Effect.succeed([]);
  }
  if (field === undefined) {
    return invalid(`${where}: atLeast, atMost and exists need a field`);
  }
  if (atLeast !== undefined && atMost !== undefined && atLeast > atMost) {
    return invalid(`${where}: atLeast is above atMost`);
  }
  return Effect.succeed([
    ...(ranged
      ? [
          {
            field,
            kind: "range" as const,
            ...(atLeast === undefined ? {} : { min: atLeast }),
            ...(atMost === undefined ? {} : { max: atMost }),
          },
        ]
      : []),
    ...(exists === undefined
      ? []
      : [{ exists, field, kind: "exists" as const }]),
  ]);
};

/** One asked condition as the conditions the store checks; each operator given is one. */
export const conditionsOf = (
  asked: Asked,
  index: number
): Effect.Effect<readonly Condition[], InvalidSearch> =>
  Effect.gen(function* conditions() {
    const where = `where[${index}]`;
    if (asked.field?.trim() === "") {
      return yield* invalid(
        `${where}: field is empty; leave it out to look at every field`
      );
    }
    const all = [
      ...(yield* valueConditions(asked, where)),
      ...(yield* fieldConditions(asked, where)),
    ];
    return all.length === 0
      ? yield* invalid(
          `${where}: give at least one of equals, contains, atLeast, atMost, exists`
        )
      : all;
  });

export const whenOf = (name: string, text: string | undefined, now: number) => {
  if (text === undefined) {
    return Effect.succeed(undefined);
  }
  const time = parseWhen(text, now);
  if (time !== undefined && !(time >= 0 && time <= MAX_TIME)) {
    return invalid(
      `${name}: ${JSON.stringify(text)} is a time outside what can be stored`
    );
  }
  return time === undefined
    ? invalid(
        `${name}: ${JSON.stringify(text)} is neither an ISO 8601 time (2026-12-03T00:00:00Z) nor a span back from now (30m, 24h, 7d)`
      )
    : Effect.succeed(time);
};

/** What a search or a count asks, checked: its conditions, its window, and where to continue. */
export const questionOf = (
  input: {
    readonly where?: readonly Asked[] | undefined;
    readonly from?: string | undefined;
    readonly to?: string | undefined;
    readonly cursor?: string | undefined;
  },
  now: number
) =>
  Effect.gen(function* question() {
    const conditions = (yield* Effect.all(
      (input.where ?? []).map((one, index) => conditionsOf(one, index))
    )).flat();
    const from = yield* whenOf("from", input.from, now);
    const to = yield* whenOf("to", input.to, now);
    if (from !== undefined && to !== undefined && from >= to) {
      return yield* invalid("from is not before to");
    }
    const mark = markOf(input);
    const before =
      input.cursor === undefined ? undefined : readCursor(input.cursor, mark);
    if (before === "malformed") {
      return yield* invalid(
        "cursor is not one this function gave: pass `next` from an earlier answer, unchanged"
      );
    }
    if (before === "foreign") {
      return yield* invalid(
        "cursor belongs to a call with other conditions or another time window: send the same where, from and to as the call that returned it, or leave cursor out to start over"
      );
    }
    return { before, conditions, from, mark, to };
  });

/** The window as it was understood, for the answer: present when `from` or `to` was given. */
export const windowOf = (from: number | undefined, to: number | undefined) =>
  from === undefined && to === undefined
    ? {}
    : {
        window: {
          ...(from === undefined ? {} : { from: iso(from) }),
          ...(to === undefined ? {} : { to: iso(to) }),
        },
      };

/** An older interval may have been pruned, even when some events matched. */
export const historyOf = (
  from: number | undefined,
  oldest: number | undefined
) =>
  from !== undefined && (oldest === undefined || from < oldest)
    ? {
        incompleteHistory: true as const,
        retainedFrom: oldest === undefined ? null : iso(oldest),
      }
    : {};
