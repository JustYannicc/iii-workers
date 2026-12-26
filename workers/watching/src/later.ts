// Saving for later, the queue, and what to play next.
import { Clock, Effect } from "effect";
import type { Schema, Types } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";
import { EvlogLogger, implement } from "iii-effect";

import {
  listLater,
  playNext,
  removeFromLater,
  saveForLater,
} from "./contracts.ts";
import type { Suggestion, Waiting } from "./contracts.ts";
import type { Plays } from "./finished.ts";
import { removeKept, saveKept } from "./later-store.ts";
import type { Item, Problem } from "./shapes.ts";
import { unavailable } from "./store.ts";
import { offered } from "./version.ts";
import { asWaiting, gather, keptHere } from "./waiting.ts";

/** Reads and changes the two lists in one transaction, so two calls at once never cross. */
const changing = <A, R>(
  change: Effect.Effect<A, Schema.SchemaError | SqlError.SqlError, R>
) =>
  SqlClient.SqlClient.pipe(
    Effect.flatMap((sql) => sql.withTransaction(change)),
    Effect.mapError(unavailable)
  );

const saveLive = implement(saveForLater, (asked) =>
  Effect.gen(function* saveHandler() {
    const log = yield* EvlogLogger;
    log.set({
      watching: { item: asked.item.id, service: asked.item.service },
    });
    const { change, stands } = yield* changing(saveKept(asked));
    log.set({ watching: { change, list: stands.list, place: stands.place } });
    const { addedAt, item, list, place, why = null } = stands;
    return {
      change,
      waiting: asWaiting(
        keptHere({ added_at: addedAt, item, why }, list, place)
      ),
    };
  })
);

const removeLive = implement(removeFromLater, ({ item }) =>
  Effect.gen(function* removeHandler() {
    const log = yield* EvlogLogger;
    const wasKept = yield* changing(removeKept(item));
    log.set({
      watching: { item: item.id, service: item.service, was_kept: wasKept },
    });
    return { was_kept_here: wasKept };
  })
);

const codesOf = (problems: readonly Problem[]) =>
  problems.map(({ code, service }) => `${service}:${code}`);

const listLive = implement(
  listLater,
  ({ limit = 50, offset = 0, ...narrowed }) =>
    Effect.gen(function* listHandler() {
      const log = yield* EvlogLogger;
      const { leftOut, problems, waiting } = yield* gather(narrowed, false);
      log.set({
        watching: {
          left_out: leftOut,
          problems: codesOf(problems),
          total: waiting.length,
        },
      });
      return {
        left_out: leftOut,
        problems,
        total: waiting.length,
        waiting: waiting
          .slice(offset, offset + limit)
          .map(({ thing }) => asWaiting(thing)),
      };
    })
);

const seriesOf = (item: Item, plays: Plays): Suggestion["show_so_far"] => {
  const last = plays.lastOfShow(item);
  if (last === undefined || item.show === undefined) {
    return undefined;
  }
  const { episode, season } = item.show;
  const before = last.item.show;
  const follows =
    episode !== undefined &&
    before?.episode !== undefined &&
    (season === before.season
      ? episode === before.episode + 1
      : season !== undefined &&
        before.season !== undefined &&
        season === before.season + 1 &&
        episode === 1);
  const seen: Types.Mutable<NonNullable<Suggestion["show_so_far"]>["last"]> = {
    at: last.at,
    title: last.item.title,
  };
  if (before?.episode !== undefined) {
    seen.episode = before.episode;
  }
  if (before?.season !== undefined) {
    seen.season = before.season;
  }
  return { follows, last: seen };
};

const progressOf = (
  item: Item,
  keys: ReadonlySet<string>,
  plays: Plays
): Suggestion["progress"] => {
  const begun = plays.begun(keys);
  if (begun === undefined) {
    return undefined;
  }
  const { at, position_seconds: position } = begun;
  const length = item.duration_seconds ?? begun.item.duration_seconds ?? 0;
  const progress: Types.Mutable<NonNullable<Suggestion["progress"]>> = { at };
  if (position !== null) {
    progress.position_seconds = position;
    if (length > 0) {
      progress.fraction = Math.min(1, position / length);
    }
  }
  return progress;
};

/** Everything known of a thing for choosing it. */
const suggested = (
  waiting: Waiting,
  keys: ReadonlySet<string>,
  plays: Plays,
  here: ReadonlySet<string>,
  nowMs: number
): Suggestion => {
  const { item } = waiting;
  const progress = progressOf(item, keys, plays);
  const series = seriesOf(item, plays);
  const suggestion: Types.Mutable<Suggestion> = {
    ...waiting,
    service_here: here.has(item.service),
  };
  if (progress !== undefined) {
    suggestion.progress = progress;
  }
  if (series !== undefined) {
    suggestion.show_so_far = series;
  }
  const out = item.published_at ?? item.released_at;
  if (out !== undefined && Date.parse(out) > nowMs) {
    suggestion.not_out = true;
  }
  return suggestion;
};

const nextLive = implement(
  playNext,
  ({ item_kinds: kinds, limit = 10, most_seconds: most, ...narrowed }) =>
    Effect.gen(function* nextHandler() {
      const log = yield* EvlogLogger;
      const gathered = yield* gather(narrowed, true);
      const { plays, problems, waiting } = gathered;
      const byService = yield* offered.pipe(Effect.orDie);
      const nowMs = yield* Clock.currentTimeMillis;
      const here = new Set(byService.keys());
      const leftOut = {
        ...gathered.leftOut,
        not_out: 0,
        other_kind: 0,
        too_long: 0,
      };
      const chosen: Suggestion[] = [];
      for (const { keys, thing } of waiting) {
        const suggestion = suggested(
          asWaiting(thing),
          keys,
          plays,
          here,
          nowMs
        );
        const { item, place, progress, not_out: isNotOut } = suggestion;
        const left =
          (item.duration_seconds ?? 0) - (progress?.position_seconds ?? 0);
        if (kinds !== undefined && !kinds.includes(item.kind)) {
          leftOut.other_kind += 1;
        } else if (most !== undefined && left > most) {
          leftOut.too_long += 1;
        } else if (isNotOut === true && place === undefined) {
          leftOut.not_out += 1;
        } else {
          chosen.push(suggestion);
        }
      }
      log.set({
        watching: {
          left_out: leftOut,
          problems: codesOf(problems),
          total: chosen.length,
        },
      });
      return {
        left_out: leftOut,
        problems,
        suggestions: chosen.slice(0, limit),
        total: chosen.length,
      };
    })
);

export const laterLive = [saveLive, removeLive, listLive, nextLive] as const;
