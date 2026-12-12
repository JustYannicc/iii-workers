import { errorMessage } from "@iii-dev/console-ui/format";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";

import type {
  HistoryStatus,
  PoolCapacityHistory,
  UsageForecastResult,
  UsageOverview,
  UsageSeries,
} from "../../../src/history-contract.ts";
import type { PoolUsageSummaryResult, Result } from "./pool-types.ts";
import type { SummaryBounds } from "./summary-range.ts";

export interface SummaryState {
  readonly bounds: SummaryBounds;
  readonly summary: Result<PoolUsageSummaryResult>;
  readonly capacity: Result<PoolCapacityHistory>;
  readonly status: Result<HistoryStatus>;
  readonly forecastError?: string;
}

export const resultOf = <A, E>(
  result: AsyncResult.AsyncResult<A, E>
): Result<A> | undefined => {
  if (result.waiting || AsyncResult.isInitial(result)) {
    return undefined;
  }
  return AsyncResult.isSuccess(result)
    ? { ok: true, value: result.value }
    : { ok: false, message: errorMessage(failureOf(result)) };
};

/** Independent reads can fail without hiding the data returned by the others. */
export const summarize = (
  bounds: SummaryBounds,
  status: Result<HistoryStatus>,
  overview: Result<UsageOverview>,
  forecast: Result<UsageForecastResult>,
  models: Result<UsageSeries> | null
): SummaryState => {
  const forecasts = forecast.ok
    ? forecast.value.forecasts
    : ({
        calculatedAt: bounds.to,
        timezone: overview.ok ? overview.value.timezone : bounds.timeZone,
        basis: "recorded-usage",
        warnings: [],
        series: [],
      } as const);
  const capacity =
    forecast.ok && forecast.value.capacity !== null
      ? ({ ok: true, value: forecast.value.capacity } as const)
      : ({
          ok: false,
          message: forecast.ok
            ? "No capacity outlook is available."
            : forecast.message,
        } as const);
  const modelResult =
    models?.ok === false
      ? {
          timezone: bounds.timeZone,
          status: "unavailable" as const,
          reason: models.message,
          groups: [],
        }
      : (models?.value ?? null);
  const result: SummaryState = {
    bounds,
    status,
    capacity,
    summary: overview.ok
      ? {
          ok: true,
          value: {
            ...overview.value,
            retainedFirstAt:
              overview.value.retainedFirstAt ??
              (status.ok ? status.value.firstAt : null),
            forecasts,
            models: modelResult,
          },
        }
      : overview,
  };
  return forecast.ok ? result : { ...result, forecastError: forecast.message };
};
