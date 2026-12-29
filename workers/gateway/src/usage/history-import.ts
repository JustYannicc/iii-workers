import { Clock, Effect, Redacted } from "effect";

import type { HistoryReadFailure } from "../history-contract.ts";
import { checkpointOf } from "./history-db.ts";
import type { ImportCheckpoint } from "./history-db.ts";
import type { HistoryKey } from "./history-ids.ts";
import { digest } from "./history-ids.ts";
import { DAY_MS } from "./history-queries.ts";
import type { MakeRoom } from "./history-quota.ts";
import { reconcileHistory } from "./history-reconcile.ts";
import type { HistoryStoreExecute } from "./history-store.ts";
import {
  historyFailure,
  loadHistoryCa,
  latestManagerEvent,
  managerRequestBudget,
  managerBase,
  readManagerPage,
} from "./manager-history.ts";
import type { ManagerRequestPolicy, Patience } from "./manager-history.ts";

const SQLITE_PAGE_HEADROOM = 1024 * 1024;

const walkPages = (
  store: HistoryStoreExecute,
  source: string,
  base: string,
  key: Redacted.Redacted,
  run: ImportCheckpoint,
  policy: ManagerRequestPolicy,
  idKey: HistoryKey,
  pagePauseMs: number,
  maxFileBytes: number,
  makeRoom: MakeRoom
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
        policy,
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
            policy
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
      const targetBytes = Math.max(
        0,
        maxFileBytes - page.bytes - SQLITE_PAGE_HEADROOM
      );
      yield* makeRoom(targetBytes, maxFileBytes);
      rows += yield* store(
        "savePage",
        source,
        run,
        page.events,
        next,
        finishedAt
      );
      yield* makeRoom(maxFileBytes, maxFileBytes);
      if (next === null) {
        return rows;
      }
      yield* Effect.sleep(pagePauseMs);
    }
  });

const refusal =
  "CPA Manager Plus refused the admin key. Check the history setting or rotate its secret.";

// Re-read the last covered day for late-arriving events. The checkpoint fixes the bounds until
// all pages are stored. An older, already covered range need not be walked again.
const nextRun = (
  coveredTo: number | null | undefined,
  now: number,
  cutoff: number
): ImportCheckpoint => ({
  from: Math.max(cutoff, (coveredTo ?? 0) - DAY_MS),
  to: Math.max(now + 1, (coveredTo ?? 0) + 1),
  position: null,
});

const retainCheckpoint = (
  checkpoint: ImportCheckpoint | null,
  cutoff: number
) => {
  if (
    checkpoint === null ||
    checkpoint.to <= cutoff ||
    (checkpoint.position !== null && checkpoint.position.ms < cutoff)
  ) {
    return null;
  }
  return { ...checkpoint, from: Math.max(checkpoint.from, cutoff) };
};

/** Where one import's admin key comes from. A refused one is remembered by its label and value. */
export interface AdminKey<R> {
  readonly label: string;
  readonly read: Effect.Effect<Redacted.Redacted, HistoryReadFailure, R>;
}

/** Imports and reconciles the usage events retained by Manager Plus. */
export const importFromManager = <R>(input: {
  readonly store: HistoryStoreExecute;
  readonly cutoff: number;
  readonly pagePauseMs: number;
  readonly source: string;
  readonly idKey: HistoryKey;
  readonly refusedKeys: Map<string, string>;
  readonly url: string;
  readonly adminKey: AdminKey<R>;
  readonly maxPageBytes: number;
  readonly maxPagesPerSync: number;
  readonly maxFileBytes: number;
  readonly makeRoom: MakeRoom;
  /** What a request does when Manager Plus is away; without it the import fails at once. */
  readonly patience?: Patience | undefined;
  readonly timeout: number;
  readonly now: number;
  readonly timeZone: string;
  readonly reconcileDays: number;
  readonly reconcileRequests: number;
}) =>
  Effect.gen(function* importHistory() {
    const {
      store,
      source,
      url,
      adminKey,
      timeout,
      now,
      idKey,
      refusedKeys,
      cutoff,
      pagePauseMs,
      maxPageBytes,
      maxPagesPerSync,
      maxFileBytes,
      makeRoom,
    } = input;
    const progress = yield* store("progressOf", source);
    yield* store("markAttempt", source, now);
    const ingest = Effect.gen(function* ingestPages() {
      const policy: ManagerRequestPolicy = {
        ca: yield* loadHistoryCa(),
        maxPageBytes,
        budget: managerRequestBudget(maxPagesPerSync),
        patience: input.patience,
        timeout,
      };
      const key = yield* adminKey.read;
      if (Redacted.value(key).trim() === "") {
        return yield* historyFailure(
          "The CPA Manager Plus admin secret is empty."
        );
      }
      const base = managerBase(url);
      const fingerprint = digest(url, adminKey.label, Redacted.value(key));
      if (refusedKeys.get(source) === fingerprint) {
        return yield* historyFailure(refusal);
      }
      refusedKeys.delete(source);

      const checkpoint = retainCheckpoint(checkpointOf(progress), cutoff);
      const run = checkpoint ?? nextRun(progress?.covered_to, now, cutoff);
      if (checkpoint === null) {
        yield* store("beginRun", source, run);
      }
      const pageRows = yield* walkPages(
        store,
        source,
        base,
        key,
        run,
        policy,
        idKey,
        pagePauseMs,
        maxFileBytes,
        makeRoom
      );
      if (pageRows === null) {
        refusedKeys.set(source, fingerprint);
        return yield* historyFailure(refusal);
      }
      let rows = pageRows;
      // A resumed backfill may have a frozen upper bound. Catch up to this invocation's start.
      if (run.to <= now) {
        const following = nextRun(run.to, now, cutoff);
        yield* Effect.sleep(pagePauseMs);
        yield* store("beginRun", source, following);
        const caughtUp = yield* walkPages(
          store,
          source,
          base,
          key,
          following,
          policy,
          idKey,
          pagePauseMs,
          maxFileBytes,
          makeRoom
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
          store,
          source,
          base,
          key,
          idKey,
          policy,
          now,
          timeZone: input.timeZone,
          timeout,
          days: input.reconcileDays,
          budget: input.reconcileRequests,
          cutoff,
          pagePauseMs,
          maxFileBytes,
          makeRoom,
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
      Effect.tapError((failure) => store("markError", source, failure.message))
    );
  });
