// The functions: each turns its input into a question for the store, lets the search run inside
// its time budget, and puts what was asked and what came back on its wide event.
import { Clock, Context, Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { historyOf, questionOf, windowOf } from "./ask.ts";
import { fields, search, status } from "./contracts.ts";
import { cursorOf } from "./cursor.ts";
import { spanOf, usedBytes } from "./db.ts";
import { elapsedMs, find, hinting } from "./drive.ts";
import type { Counts } from "./intake.ts";
import { overviewOf } from "./overview.ts";
import { settings } from "./settings.ts";
import { shaped } from "./shape.ts";
import { reading, Store } from "./store.ts";
import { iso } from "./when.ts";

/** What the recorder reports, for events::status; absent while it has not reported yet. */
export class Recording extends Context.Service<
  Recording,
  { readonly counts: Effect.Effect<Counts | undefined> }
>()("events/Recording") {}

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searchHandler() {
    const log = yield* EvlogLogger;
    const started = performance.now();
    log.set({
      search: {
        cursor: input.cursor !== undefined,
        from: input.from,
        to: input.to,
        where: (input.where ?? []).slice(0, 20),
      },
    });
    const { before, conditions, from, mark, to } = yield* questionOf(
      input,
      yield* Clock.currentTimeMillis
    );
    const found = yield* find({
      before,
      conditions,
      from,
      limit: input.limit ?? 20,
      to,
    });
    // Nothing at all, from the start of the search: say what in the question may be why.
    const hints =
      found.hits.length === 0 && before === undefined
        ? yield* hinting(conditions, { from, to })
        : [];
    const tookMs = elapsedMs(started);
    log.set({
      search: {
        found: found.hits.length,
        hints: hints.length,
        stopped: found.stopped,
        tookMs,
      },
    });
    return {
      events: found.hits.map((hit) => shaped(hit, input.select)),
      ...historyOf(from, found.retained),
      searchedBackTo: iso(found.reached),
      tookMs,
      ...(hints.length === 0 ? {} : { hints }),
      ...(found.next === undefined ? {} : { next: cursorOf(found.next, mark) }),
      ...(found.stopped === undefined ? {} : { stopped: found.stopped }),
      ...windowOf(from, to),
    };
  })
);

export const fieldsLive = implement(fields, (input) =>
  Effect.gen(function* fieldsHandler() {
    const log = yield* EvlogLogger;
    const store = yield* Store;
    const { db } = yield* store.open;
    const { overview, span } = yield* reading(() => ({
      overview: overviewOf(db, {
        limit: input.limit ?? 100,
        matching: input.matching ?? "",
        values: input.values ?? 5,
      }),
      span: spanOf(db),
    }));
    log.set({
      fields: {
        matching: input.matching,
        more: overview.more,
        returned: overview.fields.length,
      },
    });
    return {
      events: span.events,
      fields: overview.fields,
      more: overview.more,
      ...(span.newest === undefined ? {} : { newest: iso(span.newest) }),
      ...(span.oldest === undefined ? {} : { oldest: iso(span.oldest) }),
    };
  })
);

const megabytes = (bytes: number) => Math.round(bytes / 1024 / 10.24) / 100;

const recordingOf = (counts: Counts) => ({
  caughtUp: counts.caughtUp,
  dropped: counts.dropped,
  duplicates: counts.duplicates,
  received: counts.received,
  removed: counts.removed,
  since: iso(counts.since),
  skipped: counts.skipped,
  state: counts.state,
  stored: counts.stored,
  waiting: counts.waiting,
  ...(counts.engineDropped === undefined
    ? {}
    : { engineDropped: counts.engineDropped }),
  ...(counts.lastStored === undefined
    ? {}
    : { lastStored: iso(counts.lastStored) }),
});

export const statusLive = implement(status, () =>
  Effect.gen(function* statusHandler() {
    const log = yield* EvlogLogger;
    const { maxMegabytes, retentionDays } = yield* settings.get;
    const counts = yield* (yield* Recording).counts;
    const store = yield* Store;
    // A store that is not there yet is an answer here, not a failure: nothing is stored.
    const open = yield* Effect.option(store.open);
    const stored = Option.isNone(open)
      ? { bytes: 0, span: { events: 0, newest: undefined, oldest: undefined } }
      : yield* reading(() => ({
          bytes: usedBytes(open.value.db),
          span: spanOf(open.value.db),
        }));
    log.set({
      store: {
        events: stored.span.events,
        megabytes: megabytes(stored.bytes),
        recorder: counts?.state,
      },
    });
    return {
      limits: { megabytes: maxMegabytes, retentionDays },
      stored: {
        events: stored.span.events,
        megabytes: megabytes(stored.bytes),
        ...(stored.span.newest === undefined
          ? {}
          : { newest: iso(stored.span.newest) }),
        ...(stored.span.oldest === undefined
          ? {}
          : { oldest: iso(stored.span.oldest) }),
      },
      ...(counts === undefined ? {} : { recorder: recordingOf(counts) }),
    };
  })
);
