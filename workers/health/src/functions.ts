// The layer's functions: reading what the store keeps, and handing records in. Wide events carry
// kinds, counts and providers, never a value.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  coverage,
  forgetSource,
  ingest,
  listChanges,
  listDays,
  listKinds,
  listSamples,
  listSources,
  listWorkouts,
  RecordsRefused,
} from "./contracts.ts";
import type { Day, Kind } from "./contracts.ts";
import { aggregateOf, describe, isKind, KIND_IDS, unitOf } from "./kinds.ts";
import {
  inOrder,
  note,
  Numbers,
  parseJson,
  providerOf,
  rankOf,
} from "./read.ts";
import { toInstant } from "./rows.ts";
import { settings } from "./settings.ts";
import {
  changeRows,
  coverageRows,
  dayRows,
  forget,
  samplePage,
  sources,
  workoutRows,
} from "./store.ts";
import { announce, keep, noteBatch, unavailable } from "./write.ts";

const PageToken = Schema.Tuple([Schema.Finite, Schema.Int, Schema.String]);
const CHANGE_TYPES = ["sample", "daily", "sleep", "workout"] as const;
const isChangeType = (word: string): word is (typeof CHANGE_TYPES)[number] =>
  CHANGE_TYPES.some((type) => type === word);

export const listKindsLive = implement(listKinds, () =>
  Effect.succeed({
    kinds: KIND_IDS.map((kind) => ({
      aggregate: aggregateOf(kind),
      description: describe(kind),
      kind,
      unit: unitOf(kind),
    })),
  })
);

export const listSourcesLive = implement(listSources, ({ provider }) =>
  Effect.gen(function* listing() {
    const rows = yield* sources(provider).pipe(Effect.mapError(unavailable));
    yield* note({ sources: rows.length });
    return { sources: rows };
  })
);

const encodePage = (row: { start_ms: number; feed: number; key: string }) =>
  Buffer.from(JSON.stringify([row.start_ms, row.feed, row.key])).toString(
    "base64url"
  );

const decodePage = (after: string | undefined) => {
  if (after === undefined) {
    return Effect.succeed(undefined);
  }
  const parsed = parseJson(
    PageToken,
    Buffer.from(after, "base64url").toString(),
    null
  );
  return parsed === null
    ? Effect.fail(
        new RecordsRefused({
          reason: "after is not the next of an earlier page",
        })
      )
    : Effect.succeed({ feed: parsed[1], key: parsed[2], start_ms: parsed[0] });
};

export const listSamplesLive = implement(
  listSamples,
  ({ after, from, kind, limit, sources: only, to }) =>
    Effect.gen(function* listing() {
      yield* inOrder(from, to);
      const { page_size } = yield* settings.get;
      const size = limit ?? page_size;
      const start = yield* decodePage(after);
      const rows = yield* samplePage({
        ...(start === undefined ? {} : { after: start }),
        from,
        kind,
        limit: size,
        only,
        to,
      }).pipe(Effect.mapError(unavailable));
      const page = rows.slice(0, size);
      const last = page.at(-1);
      yield* note({ kind, samples: page.length });
      return {
        ...(rows.length > size && last !== undefined
          ? { next: encodePage(last) }
          : {}),
        samples: page.map((row) => ({
          date: row.date,
          ...(row.details === null
            ? {}
            : { details: parseJson(Numbers, row.details, {}) }),
          end: toInstant(row.end_ms),
          kind,
          offset: row.offset_min,
          source: row.source,
          start: toInstant(row.start_ms),
          value: row.value,
        })),
        unit: unitOf(kind),
      };
    })
);

export const listDaysLive = implement(
  listDays,
  ({ from, kinds, sources: only, to }) =>
    Effect.gen(function* listing() {
      yield* inOrder(from, to);
      const { priority } = yield* settings.get;
      const provider = yield* providerOf;
      const { fromDailies, fromSamples } = yield* dayRows(
        kinds,
        from,
        to,
        only
      ).pipe(Effect.mapError(unavailable));
      interface Entry {
        count: number;
        from: "daily" | "samples";
        source: number;
        value: number;
      }
      const byDay = new Map<
        string,
        { date: string; kind: Kind; entries: Map<number, Entry> }
      >();
      const slot = (date: string, kind: Kind) => {
        const id = `${date}\u0000${kind}`;
        let day = byDay.get(id);
        if (day === undefined) {
          day = { date, entries: new Map(), kind };
          byDay.set(id, day);
        }
        return day;
      };
      for (const row of fromSamples) {
        if (!isKind(row.kind)) {
          continue;
        }
        const aggregate = aggregateOf(row.kind);
        const value = {
          average: row.mean,
          latest: row.last_value,
          sum: row.total,
        }[aggregate];
        slot(row.date, row.kind).entries.set(row.source, {
          count: row.n,
          from: "samples",
          source: row.source,
          value,
        });
      }
      // A source's own figure for the day wins over adding up its samples.
      for (const row of fromDailies) {
        if (!isKind(row.kind)) {
          continue;
        }
        slot(row.date, row.kind).entries.set(row.source, {
          count: 0,
          from: "daily",
          source: row.source,
          value: row.value,
        });
      }
      const days: Day[] = [];
      for (const day of byDay.values()) {
        const rank = rankOf(priority, day.kind);
        const entries = [...day.entries.values()].toSorted(
          (a, b) =>
            rank(provider(a.source)) - rank(provider(b.source)) ||
            Number(b.from === "daily") - Number(a.from === "daily") ||
            b.count - a.count ||
            b.value - a.value
        );
        const [best] = entries;
        if (best !== undefined) {
          days.push({
            date: day.date,
            kind: day.kind,
            source: best.source,
            sources: entries,
            unit: unitOf(day.kind),
            value: best.value,
          });
        }
      }
      days.sort(
        (a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind)
      );
      yield* note({ days: days.length, kinds: kinds.join(",") });
      return { days };
    })
);

export const listWorkoutsLive = implement(
  listWorkouts,
  ({ activity, from, sources: only, to }) =>
    Effect.gen(function* listing() {
      yield* inOrder(from, to);
      const rows = yield* workoutRows(from, to, only, activity).pipe(
        Effect.mapError(unavailable)
      );
      yield* note({ workouts: rows.length });
      return {
        workouts: rows.map((row) => ({
          activity: row.activity,
          date: row.date,
          details: parseJson(Numbers, row.details, {}),
          ...(row.distance === null ? {} : { distance: row.distance }),
          end: toInstant(row.end_ms),
          ...(row.energy === null ? {} : { energy: row.energy }),
          ...(row.hr_avg === null ? {} : { heart_rate_average: row.hr_avg }),
          ...(row.hr_max === null ? {} : { heart_rate_max: row.hr_max }),
          key: row.key,
          offset: row.offset_min,
          source: row.source,
          start: toInstant(row.start_ms),
          ...(row.steps === null ? {} : { steps: row.steps }),
        })),
      };
    })
);

export const coverageLive = implement(coverage, ({ provider }) =>
  Effect.gen(function* covering() {
    const known = yield* sources(provider).pipe(Effect.mapError(unavailable));
    const covered = yield* coverageRows(provider).pipe(
      Effect.mapError(unavailable)
    );
    yield* note({ covered: covered.length, sources: known.length });
    return {
      covered: covered.toSorted(
        (a, b) => a.source - b.source || a.of.localeCompare(b.of)
      ),
      sources: known,
    };
  })
);

export const listChangesLive = implement(listChanges, ({ after = 0, limit }) =>
  Effect.gen(function* listing() {
    const { page_size } = yield* settings.get;
    const size = limit ?? page_size;
    const rows = yield* changeRows(after, size).pipe(
      Effect.mapError(unavailable)
    );
    const page = rows.slice(0, size);
    yield* note({ changes: page.length });
    return {
      changes: page.map((row) => ({
        date: row.date,
        deleted: row.deleted === 1,
        key: row.key,
        ...(row.kind !== null && isKind(row.kind) ? { kind: row.kind } : {}),
        seq: row.seq,
        source: row.source,
        type: isChangeType(row.type) ? row.type : "sample",
      })),
      cursor: page.at(-1)?.seq ?? after,
      more: rows.length > size,
    };
  })
);

export const ingestLive = implement(
  ingest,
  ({ account, complete, provider, records }) =>
    Effect.gen(function* ingesting() {
      const kept = yield* keep({
        account: account ?? "",
        complete,
        provider,
        records,
      });
      yield* noteBatch("ingest", provider, kept);
      return {
        changed: kept.changed,
        cursor: kept.cursor,
        received: kept.received,
        refused: kept.refused,
      };
    })
);

export const forgetSourceLive = implement(
  forgetSource,
  ({ account, provider }) =>
    Effect.gen(function* forgetting() {
      const written = yield* forget(provider, account).pipe(
        Effect.mapError(unavailable)
      );
      yield* announce(written, provider);
      yield* note({ deleted: written.changed, provider });
      return { cursor: written.cursor, deleted: written.changed };
    })
);

export const reads = [
  listKindsLive,
  listSourcesLive,
  listSamplesLive,
  listDaysLive,
  listWorkoutsLive,
  coverageLive,
  listChangesLive,
] as const;
