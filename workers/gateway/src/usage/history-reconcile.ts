import { randomUUID } from "node:crypto";

import type { Redacted } from "effect";
import { Effect } from "effect";

import { addUsageDays, usageDay, usageDayStart } from "./calendar.ts";
import type { ImportRun } from "./history-db.ts";
import type { HistoryKey } from "./history-ids.ts";
import { digest } from "./history-ids.ts";
import { DAY_MS } from "./history-queries.ts";
import type { HistoryQuotaSummary } from "./history-quota.ts";
import { pruneHistoryToSize } from "./history-quota.ts";
import type { HistoryStoreExecute } from "./history-store.ts";
import { readManagerDayCount, readManagerPage } from "./manager-history.ts";
import type { ManagerRequestPolicy } from "./manager-history.ts";

const SQLITE_PAGE_HEADROOM = 1024 * 1024;

/** Check each completed day with events.total_count. Keep the horizon and cursor across failures. */
export const reconcileHistory = (input: {
  readonly store: HistoryStoreExecute;
  readonly cutoff: number;
  readonly pagePauseMs: number;
  readonly source: string;
  readonly base: string;
  readonly key: Redacted.Redacted;
  readonly idKey: HistoryKey;
  readonly policy: ManagerRequestPolicy;
  readonly maxFileBytes: number;
  readonly quota: HistoryQuotaSummary;
  readonly days: number;
  readonly budget: number;
  readonly timeout: number;
  readonly now: number;
  readonly timeZone: string;
}) =>
  Effect.gen(function* reconcile() {
    const {
      base,
      budget,
      store,
      key,
      now,
      source,
      timeout,
      timeZone,
      cutoff,
      pagePauseMs,
      policy,
      maxFileBytes,
      quota,
    } = input;
    const sweep = digest(source, timeZone);
    const claim = randomUUID();
    const through = usageDay(now, timeZone);
    const cutoffDay = usageDay(cutoff, timeZone);
    const earliest =
      usageDayStart(cutoffDay, timeZone) < cutoff
        ? addUsageDays(cutoffDay, 1)
        : cutoffDay;
    const dayFrom = addUsageDays(through, -input.days);
    const active = yield* store(
      "claimSweep",
      sweep,
      dayFrom < earliest ? earliest : dayFrom,
      through,
      claim,
      now + (budget + 1) * (timeout * 1000 + pagePauseMs) + 60_000,
      now,
      now - DAY_MS
    );
    if (active === undefined) {
      return 0;
    }
    const run = Effect.gen(function* walkDays() {
      let day = active.day < earliest ? earliest : active.day;
      let cursor =
        day !== active.day ||
        active.before_ms === null ||
        active.before_id === null
          ? null
          : { ms: active.before_ms, id: active.before_id };
      let rows = 0;
      let requests = 0;
      while (day < active.through && requests < budget) {
        const bounds = {
          from: usageDayStart(day, timeZone),
          to: usageDayStart(addUsageDays(day, 1), timeZone),
        };
        if (cursor === null) {
          requests += 1;
          const count = yield* readManagerDayCount(
            base,
            key,
            bounds.from,
            bounds.to,
            policy
          );
          if (count === null) {
            return null;
          }
          if ((yield* store("countEvents", source, bounds)) === count) {
            day = addUsageDays(day, 1);
            yield* store("saveSweepCursor", sweep, claim, day, null);
            continue;
          }
          if (requests === budget) {
            break;
          }
        }
        const pageRun: ImportRun = { ...bounds, cursor };
        requests += 1;
        const page = yield* readManagerPage(
          base,
          key,
          pageRun,
          policy,
          input.idKey
        );
        if (page.refused) {
          return null;
        }
        cursor = page.next;
        if (cursor === null) {
          day = addUsageDays(day, 1);
        }
        const targetBytes = Math.max(
          0,
          maxFileBytes - page.bytes - SQLITE_PAGE_HEADROOM
        );
        yield* pruneHistoryToSize(store, targetBytes, maxFileBytes, quota);
        rows += yield* store(
          "saveSweepPage",
          source,
          sweep,
          claim,
          day,
          cursor,
          page.events
        );
        yield* pruneHistoryToSize(store, maxFileBytes, maxFileBytes, quota);
        if (day < active.through && requests < budget) {
          yield* Effect.sleep(pagePauseMs);
        }
      }
      if (day >= active.through) {
        yield* store("completeSweep", sweep, claim, now);
      }
      return rows;
    });
    return yield* run.pipe(
      Effect.ensuring(store("releaseSweep", sweep, claim).pipe(Effect.ignore))
    );
  });
