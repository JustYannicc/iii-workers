import type { DatabaseSync } from "node:sqlite";

import { Clock, Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { readAccounts } from "../accounts.ts";
import { findInstance, requireKeyDestination } from "../destinations.ts";
import { HistoryFile } from "../environment.ts";
import {
  historyStatus,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../history-contract.ts";
import type { HistoryStatus, UsageRange } from "../history-contract.ts";
import { connect } from "../management.ts";
import { settings } from "../settings.ts";
import type { Instance } from "../settings.ts";
import { nameAccounts, readAccountPage } from "./history-accounts.ts";
import {
  ensureHistoryZone,
  localHistory,
  progressOf,
  withHistoryDb,
} from "./history-db.ts";
import { forecastHistory } from "./history-forecast.ts";
import type { HistoryKey } from "./history-ids.ts";
import { overview } from "./history-overview.ts";
import { parseRange, readDaily } from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import { readCoverage, readStatus } from "./history-status.ts";
import { HistoryJobs, historySource } from "./history-sync.ts";
import { historyFailure, privateHttp } from "./manager-history.ts";
import { readPrices } from "./prices.ts";
import type { Prices } from "./prices.ts";
import { summaryGroups } from "./summary-buckets.ts";

const noHistory = (timeZone: string): HistoryStatus => ({
  timezone: timeZone,
  configured: false,
  firstAt: null,
  lastAt: null,
  lastImportAt: null,
  lastError: null,
  rowsByMonth: [],
  rows: 0,
  liveRows: 0,
  importedRows: 0,
  sources: [],
});

interface History {
  readonly db: DatabaseSync | null;
  readonly instance: Instance | undefined;
  readonly idKey?: HistoryKey;
  readonly source: string;
  readonly status: HistoryStatus;
  readonly coverage: readonly Interval[];
  readonly prices: Prices | undefined;
  readonly watermark: number | null;
}

const readHistory = <A>(
  name: string | undefined,
  read: (history: History) => A
) =>
  Effect.gen(function* historyRead() {
    const config = yield* settings.get;
    const instance = findInstance(config.instances, name);
    if (instance === undefined && name !== undefined) {
      return yield* historyFailure(
        "The selected gateway instance is not configured."
      );
    }
    const log = yield* EvlogLogger;
    const history = instance?.history;
    if (instance === undefined || history === undefined) {
      log.set({ history: { configured: false } });
      return yield* localHistory(() =>
        read({
          db: null,
          instance,
          source: "",
          status: noHistory(config.timeZone),
          coverage: [],
          prices: undefined,
          watermark: null,
        })
      );
    }
    yield* requireKeyDestination(
      instance.name,
      "history",
      history.url,
      history.adminKey
    );
    const source = historySource(instance.name, history.url);
    log.set({ gateway: { instance: instance.name } });
    const jobs = yield* HistoryJobs;
    const path = yield* HistoryFile;
    return yield* withHistoryDb(path, (db, idKey) =>
      Effect.gen(function* readWithStore() {
        const progress = yield* localHistory(() => progressOf(db, source));
        const now = yield* Clock.currentTimeMillis;
        const last = Math.max(progress?.attempted ?? 0, progress?.synced ?? 0);
        if (now - last >= 60_000 * config.historyStaleMinutes) {
          yield* jobs.schedule(instance.name, true);
        }
        return yield* localHistory(() => {
          ensureHistoryZone(db, source, config.timeZone);
          const status = readStatus(db, source, config.timeZone);
          log.set({
            history: {
              configured: true,
              rows: status.rows,
              lastSyncAt: status.lastImportAt,
            },
          });
          return read({
            db,
            idKey,
            instance,
            source,
            status,
            coverage: readCoverage(db, source),
            watermark: progress?.covered_to ?? null,
            prices: readPrices(db, config.historyPricesUrl),
          });
        });
      })
    );
  });

const readRange = <A>(
  request: UsageRange,
  read: (history: History, range: Interval) => A
) =>
  localHistory(() => parseRange(request)).pipe(
    Effect.flatMap((range) =>
      readHistory(request.instance, (history) => read(history, range))
    )
  );

export const historyStatusLive = implement(historyStatus, ({ instance }) =>
  readHistory(instance, ({ status }) => status)
);

export const usageOverviewLive = implement(usageOverview, (request) =>
  readRange(
    request,
    ({ db, source, coverage, status, prices, watermark }, range) =>
      overview(db, source, range, coverage, status, prices, watermark)
  )
);

export const usageSeriesLive = implement(usageSeries, (request) =>
  readRange(request, ({ db, source, coverage, prices, status }, range) => ({
    timezone: status.timezone,
    status: "available" as const,
    groups:
      db === null
        ? []
        : summaryGroups(
            readDaily(db, source, range, status.timezone),
            range,
            coverage,
            prices,
            status.timezone,
            "model"
          ),
  }))
);

export const usageForecastLive = implement(usageForecast, (request) =>
  readRange(request, ({ db, source, coverage, status, prices }, range) =>
    forecastHistory(db, source, range.to, coverage, status, prices)
  )
);

export const usageAccountsLive = implement(usageAccounts, (request) =>
  Effect.gen(function* accounts() {
    const { instance, page, idKey } = yield* readRange(
      request,
      (
        {
          db,
          idKey: key,
          instance: selected,
          source,
          coverage,
          prices,
          status,
        },
        range
      ) => ({
        instance: selected,
        idKey: key,
        page:
          db === null
            ? { timezone: status.timezone, groups: [], next: null, asOf: null }
            : readAccountPage(
                db,
                source,
                range,
                coverage,
                prices,
                status.timezone,
                request.cursor
              ),
      })
    );
    if (
      instance === undefined ||
      idKey === undefined ||
      page.groups.length === 0
    ) {
      return page;
    }
    const entries = yield* privateHttp(
      connect(instance.name).pipe(
        Effect.flatMap(readAccounts),
        Effect.map((answer) => answer.entries),
        Effect.catch((error) =>
          error._tag === "DestinationNotAllowed"
            ? Effect.fail(error)
            : Effect.succeed([])
        )
      )
    );
    return nameAccounts(instance, entries, idKey, page);
  })
);
