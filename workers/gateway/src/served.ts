// What each mode of this entry point serves. A managed gateway has the team's reads alone: what
// changes or spends on a proxy's accounts, the limit resets among it, is not registered there.
import {
  removeAccountLive,
  setEnabledLive,
  signInCancelLive,
  signInFinishLive,
  signInStartLive,
  signInStatusLive,
} from "./account-actions.ts";
import {
  claudeAccountsDescribeLive,
  claudeAccountsListLive,
  codexAccountsDescribeLive,
  codexAccountsListLive,
} from "./account-owners.ts";
import {
  balanceApplyLive,
  balanceExplainLive,
  balanceSharesLive,
} from "./balance-handlers.ts";
import { balanceRunLive } from "./balance-run.ts";
import { capsListLive } from "./cap-list.ts";
import { capacityRunwayLive, capacitySampleLive } from "./capacity-handlers.ts";
import {
  accountsListLive,
  modelsListLive,
  statusLive,
  usageReadLive,
} from "./handlers.ts";
import { poolModeLive } from "./pool-handlers.ts";
import {
  resetsAllowLive,
  resetsUsedLive,
  resetUseWhenEmptyLive,
} from "./resets-when-empty.ts";
import { resetsListLive, resetUseLive } from "./resets.ts";
import { teamClaudeWeeksLive } from "./team/panel-claude-weeks.ts";
import { teamForecastLive } from "./team/panel-forecast.ts";
import { teamGaugesLive } from "./team/panel-gauges.ts";
import { teamHealthLive } from "./team/panel-health.ts";
import { teamLimitsLive } from "./team/panel-live-limits.ts";
import { teamPlanningStatusLive } from "./team/panel-planning-status.ts";
import { teamPoolLive } from "./team/panel-pool.ts";
import { teamToolsLive } from "./team/panel-tools.ts";
import { teamUsageLive } from "./team/panel-usage.ts";
import { turnLive } from "./turns.ts";
import {
  historyStatusLive,
  usageAccountsLive,
  usageForecastLive,
  usageOverviewLive,
  usageSeriesLive,
  usageSourceLive,
} from "./usage/history-handlers.ts";
import { historySyncLive } from "./usage/history-sync.ts";

const panels = [
  teamGaugesLive,
  teamLimitsLive,
  teamHealthLive,
  teamPlanningStatusLive,
  teamClaudeWeeksLive,
  teamPoolLive,
  teamToolsLive,
  teamUsageLive,
  teamForecastLive,
] as const;

export const managedFunctions = () =>
  [poolModeLive("team"), ...panels] as const;

export const personalFunctions = () =>
  [
    poolModeLive("personal"),
    statusLive,
    accountsListLive,
    claudeAccountsDescribeLive,
    claudeAccountsListLive,
    codexAccountsDescribeLive,
    codexAccountsListLive,
    modelsListLive,
    usageReadLive,
    turnLive,
    capsListLive,
    setEnabledLive,
    removeAccountLive,
    signInStartLive,
    signInFinishLive,
    signInStatusLive,
    signInCancelLive,
    balanceSharesLive,
    balanceApplyLive,
    balanceExplainLive,
    balanceRunLive,
    historyStatusLive,
    historySyncLive,
    usageAccountsLive,
    usageForecastLive,
    usageOverviewLive,
    usageSeriesLive,
    usageSourceLive,
    capacityRunwayLive,
    capacitySampleLive,
    resetsListLive,
    resetUseLive,
    resetUseWhenEmptyLive,
    resetsUsedLive,
    resetsAllowLive,
    ...panels,
  ] as const;
