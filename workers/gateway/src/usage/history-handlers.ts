import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { canSeeAccountEmails } from "../account-email-access.ts";
import { readAccounts } from "../accounts.ts";
import { findInstance, requireKeyDestination } from "../destinations.ts";
import { HistoryPricesUrl } from "../environment.ts";
import {
  historyStatus,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../history-contract.ts";
import type { HistoryReadFailure, UsageRange } from "../history-contract.ts";
import { connect } from "../management.ts";
import { settings } from "../settings.ts";
import { nameAccounts } from "./history-accounts.ts";
import { localHistory } from "./history-db.ts";
import { resolveHistoryIdKeyIfConfigured } from "./history-id-key.ts";
import { parseRange } from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import { historyReads } from "./history-read.ts";
import { HistoryStore } from "./history-store.ts";
import { historySource } from "./history-sync.ts";
import { historyFailure, privateHttp } from "./manager-history.ts";

const selectedHistory = (name: string | undefined) =>
  Effect.gen(function* selectHistory() {
    const config = yield* settings.get;
    const instance = findInstance(config.instances, name);
    if (instance === undefined && name !== undefined) {
      return yield* historyFailure(
        "The selected gateway instance is not configured."
      );
    }
    const log = yield* EvlogLogger;
    const history = instance?.history;
    const pricesUrl = yield* HistoryPricesUrl;
    const input = { source: "", timeZone: config.timeZone, pricesUrl };
    if (instance === undefined || history === undefined) {
      log.set({ history: { configured: false } });
      return { instance, input };
    }
    if (history.adminKey !== undefined) {
      yield* requireKeyDestination(
        instance.name,
        "history",
        history.url,
        history.adminKey
      );
    }
    log.set({
      gateway: { instance: instance.name },
      history: { configured: true },
    });
    return {
      instance,
      input: {
        ...input,
        isEnded: history.adminKey === undefined,
        source: historySource(instance.name, history.url),
      },
    };
  });

export const historyStatusLive = implement(historyStatus, ({ instance }) =>
  Effect.gen(function* readStatus() {
    const { input } = yield* selectedHistory(instance);
    const store = yield* HistoryStore;
    const status =
      input.source === ""
        ? historyReads.status(null, input)
        : yield* store("status", input);
    const log = yield* EvlogLogger;
    log.set({
      history: { rows: status.rows, lastSyncAt: status.lastImportAt },
    });
    return status;
  })
);

type ReadInput = Parameters<typeof historyReads.overview>[1];
const readRange = <A>(
  request: UsageRange,
  read: (
    store: typeof HistoryStore.Service,
    input: ReadInput,
    range: Interval
  ) => Effect.Effect<A, HistoryReadFailure>
) =>
  Effect.gen(function* rangeRead() {
    const range = yield* localHistory(() => parseRange(request));
    const { input } = yield* selectedHistory(request.instance);
    const store = yield* HistoryStore;
    return yield* read(store, input, range);
  });

export const usageOverviewLive = implement(usageOverview, (request) =>
  readRange(request, (store, input, range) =>
    input.source === ""
      ? Effect.succeed(historyReads.overview(null, input, range))
      : store("overview", input, range)
  )
);
export const usageSeriesLive = implement(usageSeries, (request) =>
  readRange(request, (store, input, range) =>
    input.source === ""
      ? Effect.succeed(historyReads.series(null, input, range))
      : store("series", input, range)
  )
);
export const usageForecastLive = implement(usageForecast, (request) =>
  readRange(request, (store, input, range) =>
    input.source === ""
      ? Effect.succeed(historyReads.forecast(null, input, range))
      : store("forecast", input, range)
  )
);

export const usageAccountsLive = implement(usageAccounts, (request) =>
  Effect.gen(function* accounts() {
    const range = yield* localHistory(() => parseRange(request));
    const { instance, input } = yield* selectedHistory(request.instance);
    const store = yield* HistoryStore;
    const page =
      input.source === ""
        ? historyReads.accounts(null, input, range, request.cursor)
        : yield* store("accounts", input, range, request.cursor);
    if (
      instance === undefined ||
      instance.history === undefined ||
      page.groups.length === 0
    ) {
      return page;
    }
    const idKey = yield* resolveHistoryIdKeyIfConfigured();
    if (idKey === undefined) {
      return page;
    }
    const entries = yield* privateHttp(
      connect(instance.name).pipe(
        Effect.flatMap((connection) => readAccounts(connection, false)),
        Effect.map((answer) => answer.entries),
        Effect.catch((error) =>
          error._tag === "DestinationNotAllowed"
            ? Effect.fail(error)
            : Effect.succeed([])
        )
      )
    );
    const includeEmail = yield* canSeeAccountEmails;
    return nameAccounts(instance, entries, idKey, page, includeEmail);
  })
);
