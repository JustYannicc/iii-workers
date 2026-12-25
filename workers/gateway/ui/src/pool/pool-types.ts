import type {
  UsageForecastResult,
  UsageOverview,
  UsageSeries,
} from "../../../src/history-contract.ts";
import type { Account, AccountList } from "../types.ts";
import type { Outlook } from "./outlook-words.ts";
import type { Breakdown, Metric } from "./summary-model.ts";
import type { RangeChoice } from "./summary-range.ts";

export interface SummaryControls {
  readonly range: RangeChoice;
  readonly by: Breakdown;
  readonly metric: Metric;
  readonly onRange: (range: RangeChoice) => void;
  readonly onBy: (by: Breakdown) => void;
  readonly onMetric: (metric: Metric) => void;
}

export interface PoolUsageSummaryResult extends UsageOverview {
  readonly models: UsageSeries | null;
  readonly forecasts: UsageForecastResult["forecasts"];
}

export interface Provider {
  readonly id: string;
  readonly name: string;
}

export interface PoolView {
  readonly accountRead?: "current" | "refreshing" | "failed";
  readonly accounts: readonly Account[];
  /** By lab: when its accounts run out, as read in this visit. */
  readonly outlooks?: ReadonlyMap<string, Outlook>;
  readonly providers: readonly Provider[];
  readonly speeds?: AccountList["speeds"];
  readonly learningSpeed?: AccountList["learningSpeed"];
  readonly weeklyReservePercent?: number | undefined;
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

export interface OverviewUsageSlice {
  readonly provider: string | null;
  readonly model: string | null;
  readonly apiBilled: string | null;
  readonly apiUnpriced: number;
}
