import type { DatabaseSync } from "node:sqlite";

import { Clock, Effect, Redacted } from "effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import type { Instance } from "../settings.ts";
import {
  beginRun,
  checkpointOf,
  localHistory,
  markAttempt,
  markError,
  progressOf,
  savePage,
} from "./history-db.ts";
import type { ImportCheckpoint } from "./history-db.ts";
import type { HistoryKey } from "./history-ids.ts";
import { digest } from "./history-ids.ts";
import { DAY_MS } from "./history-queries.ts";
import { reconcileHistory } from "./history-reconcile.ts";
import {
  historyFailure,
  latestManagerEvent,
  managerBase,
  readManagerPage,
} from "./manager-history.ts";

const walkPages = (
  db: DatabaseSync,
  source: string,
  base: string,
  key: Redacted.Redacted,
  run: ImportCheckpoint,
  timeout: number,
  idKey: HistoryKey
) =>
  Effect.gen(function* walkSlices() {
    let { position } = run;
    let rows = 0;
    for (;;) {
      // The cursor's millisecond belongs to this slice even when more rows share it.
      const at = position?.ms ?? run.to - 1;
      const day = Math.floor(at / DAY_MS) * DAY_MS;
      const from = Math.max(run.from, day);
      const to = Math.min(run.to, day + DAY_MS);
      const cursor =
        position !== null && position.id !== null
          ? { ms: position.ms, id: position.id }
          : null;
      const page = yield* readManagerPage(
        base,
        key,
        { from, to, cursor },
        timeout,
        idKey
      );
      if (page.refused) {
        return null;
      }
      position = page.next;
      if (position === null && from > run.from) {
        // Skip empty stretches without making one counted request per day back to 1970.
        let older = from - 1;
        if (page.events.length === 0) {
          const latest = yield* latestManagerEvent(
            base,
            key,
            run.from,
            from,
            timeout
          );
          if (latest === null) {
            return null;
          }
          older = latest ?? 0;
        }
        if (older >= run.from) {
          position = { ms: older, id: null };
        }
      }
      const next = position;
      const finishedAt = yield* Clock.currentTimeMillis;
      rows += yield* localHistory(() =>
        savePage(db, source, run, page.events, next, finishedAt)
      );
      if (next === null) {
        return rows;
      }
    }
  });

const refusal =
  "CPA Manager Plus refused the admin key. Check the history setting or rotate its secret.";

// Re-read the last covered day for late-arriving events. The checkpoint fixes the bounds until
// all pages are stored. An older, already covered range need not be walked again.
const nextRun = (
  coveredTo: number | null | undefined,
  now: number
): ImportCheckpoint => ({
  from: Math.max(1, (coveredTo ?? 0) - DAY_MS),
  to: Math.max(now + 1, (coveredTo ?? 0) + 1),
  position: null,
});

/** Imports and reconciles the usage events retained by Manager Plus. */
export const importFromManager = (input: {
  readonly db: DatabaseSync;
  readonly source: string;
  readonly idKey: HistoryKey;
  readonly refusedKeys: Map<string, string>;
  readonly config: NonNullable<Instance["history"]>;
  readonly timeout: number;
  readonly now: number;
  readonly timeZone: string;
  readonly reconcileDays: number;
  readonly reconcileRequests: number;
}) =>
  Effect.gen(function* importHistory() {
    const { db, source, config, timeout, now, idKey, refusedKeys } = input;
    const progress = yield* localHistory(() => progressOf(db, source));
    yield* localHistory(() => {
      markAttempt(db, source, now);
    });
    const ingest = Effect.gen(function* ingestPages() {
      const key = yield* resolveSecret(config.adminKey).pipe(
        Effect.mapError(() =>
          historyFailure(
            "The CPA Manager Plus admin secret could not be resolved."
          )
        )
      );
      if (Redacted.value(key).trim() === "") {
        return yield* historyFailure(
          "The CPA Manager Plus admin secret is empty."
        );
      }
      const base = managerBase(config.url);
      const fingerprint = digest(
        config.url,
        config.adminKey,
        Redacted.value(key)
      );
      if (refusedKeys.get(source) === fingerprint) {
        return yield* historyFailure(refusal);
      }
      refusedKeys.delete(source);

      const checkpoint = checkpointOf(progress);
      const run = checkpoint ?? nextRun(progress?.covered_to, now);
      if (checkpoint === null) {
        yield* localHistory(() => {
          beginRun(db, source, run);
        });
      }
      const pageRows = yield* walkPages(
        db,
        source,
        base,
        key,
        run,
        timeout,
        idKey
      );
      if (pageRows === null) {
        refusedKeys.set(source, fingerprint);
        return yield* historyFailure(refusal);
      }
      let rows = pageRows;
      // A resumed backfill may have a frozen upper bound. Catch up to this invocation's start.
      if (run.to <= now) {
        const following = nextRun(run.to, now);
        yield* localHistory(() => {
          beginRun(db, source, following);
        });
        const caughtUp = yield* walkPages(
          db,
          source,
          base,
          key,
          following,
          timeout,
          idKey
        );
        if (caughtUp === null) {
          refusedKeys.set(source, fingerprint);
          return yield* historyFailure(refusal);
        }
        rows += caughtUp;
      }
      if (
        input.reconcileDays > 0 &&
        progress !== undefined &&
        progress.covered_to !== null
      ) {
        const historical = yield* reconcileHistory({
          db,
          source,
          base,
          key,
          idKey,
          now,
          timeZone: input.timeZone,
          timeout,
          days: input.reconcileDays,
          budget: input.reconcileRequests,
        });
        if (historical === null) {
          refusedKeys.set(source, fingerprint);
          return yield* historyFailure(refusal);
        }
        rows += historical;
      }
      return rows;
    });
    return yield* ingest.pipe(
      Effect.tapError((failure) =>
        localHistory(() => {
          markError(db, source, failure.message);
        })
      )
    );
  });
