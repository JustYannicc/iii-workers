import type { DatabaseSync } from "node:sqlite";

import { Option } from "effect";

import type { HistoryStatus } from "../history-contract.ts";
import { readAccountPage } from "./history-accounts.ts";
import { progressOf, storedZone } from "./history-db.ts";
import { forecastHistory } from "./history-forecast.ts";
import { overview } from "./history-overview.ts";
import { readDaily } from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import { readCoverage, readStatus } from "./history-status.ts";
import { readUtcDays } from "./history-utc-days.ts";
import type { UtcDays } from "./history-utc-days.ts";
import { historyFailure } from "./manager-history.ts";
import { recordingSpans } from "./own-history.ts";
import type { LiveThrough } from "./own-history.ts";
import { readPrices } from "./prices.ts";
import { summaryGroups } from "./summary-buckets.ts";

const emptyStatus = (timeZone: string, configured: boolean): HistoryStatus => ({
  timezone: timeZone,
  configured,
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

interface ReadSource {
  /** Nothing newer is fetched: the source has no key. */
  readonly isEnded?: boolean;
  readonly counting?: LiveThrough | undefined;
  readonly source: string;
  readonly timeZone: string;
  readonly pricesUrl: string;
}

const readSource = (db: DatabaseSync | null, input: ReadSource) => {
  const { source, timeZone, pricesUrl } = input;
  if (db === null) {
    return {
      db,
      source,
      status: emptyStatus(timeZone, source !== ""),
      coverage: [],
      prices: undefined,
      watermark: null,
    };
  }
  const zoneTable = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'history_zone'")
    .get();
  const rebuilding =
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name = 'history_zone_rebuild'"
      )
      .get() !== undefined &&
    db
      .prepare("SELECT 1 FROM history_zone_rebuild WHERE source = ?")
      .get(source) !== undefined;
  if (
    zoneTable === undefined ||
    rebuilding ||
    db.prepare("PRAGMA user_version").get()?.user_version !== 2
  ) {
    throw historyFailure(
      "The gateway is rebuilding its history calendar. Try again after the sync completes."
    );
  }
  const zone = Option.getOrUndefined(storedZone(db, source));
  if (zone === undefined) {
    return readSource(null, input);
  }
  const spans = recordingSpans(db, source, input.counting);
  const through = Math.max(
    progressOf(db, source)?.covered_to ?? 0,
    ...spans.map((span) => span.to)
  );
  return {
    db,
    source,
    status: readStatus(
      db,
      source,
      zone,
      input.isEnded === true && !input.counting,
      spans
    ),
    coverage: readCoverage(db, source, spans),
    prices: readPrices(db, pricesUrl),
    watermark: through || null,
  };
};

export const historyReads = {
  status: (db: DatabaseSync | null, input: ReadSource) =>
    readSource(db, input).status,
  overview: (db: DatabaseSync | null, input: ReadSource, range: Interval) => {
    const {
      db: ready,
      source,
      status,
      coverage,
      prices,
      watermark,
    } = readSource(db, input);
    return overview(ready, source, range, coverage, status, prices, watermark);
  },
  series: (db: DatabaseSync | null, input: ReadSource, range: Interval) => {
    const {
      db: ready,
      source,
      status,
      coverage,
      prices,
    } = readSource(db, input);
    return {
      timezone: status.timezone,
      status: "available" as const,
      groups:
        ready === null
          ? []
          : summaryGroups(
              readDaily(ready, source, range, status.timezone),
              range,
              coverage,
              prices,
              status.timezone,
              "model"
            ),
    };
  },
  utcDays: (db: DatabaseSync | null, input: ReadSource, asked: UtcDays) => {
    const { db: ready, source, coverage, prices } = readSource(db, input);
    return {
      days:
        ready === null
          ? []
          : readUtcDays(ready, source, asked, coverage, prices),
      until: Math.max(0, ...coverage.map(({ to }) => to)),
    };
  },
  forecast: (db: DatabaseSync | null, input: ReadSource, range: Interval) => {
    const {
      db: ready,
      source,
      status,
      coverage,
      prices,
    } = readSource(db, input);
    return forecastHistory(ready, source, range.to, coverage, status, prices);
  },
  accounts: (
    db: DatabaseSync | null,
    input: ReadSource,
    range: Interval,
    cursor: string | undefined
  ) => {
    const {
      db: ready,
      source,
      status,
      coverage,
      prices,
    } = readSource(db, input);
    return ready === null
      ? { timezone: status.timezone, groups: [], next: null, asOf: null }
      : readAccountPage(
          ready,
          source,
          range,
          coverage,
          prices,
          status.timezone,
          cursor
        );
  },
};
