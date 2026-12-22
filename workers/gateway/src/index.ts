// The SDK copies every function's input and output into its traces. A sign-in's input is the
// address the vendor sent the browser back to, with its one-time code in it.
import "iii-effect/private";
import { isMainThread } from "node:worker_threads";

import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  removeAccountLive,
  setEnabledLive,
  SignInCompletion,
  signInCancelLive,
  signInFinishLive,
  signInStartLive,
  signInStatusLive,
} from "./account-actions.ts";
import { AccountEmails } from "./accounts.ts";
import { balanceExplainLive, balanceSharesLive } from "./balance-handlers.ts";
import { balanceRunLive } from "./balance-run.ts";
import { balanceStoreLayer } from "./balance-store.ts";
import { balanceTriggersLayer } from "./balance-triggers.ts";
import { capsListLive } from "./cap-list.ts";
import {
  capacityRunwayLive,
  capacitySampleLive,
  capacitySamplerLayer,
} from "./capacity-handlers.ts";
import { capacityStoreLayer } from "./capacity-store.ts";
import { destinationsCheckLayer } from "./destinations.ts";
import { frontDoorLayer } from "./front-door.ts";
import {
  accountsListLive,
  modelsListLive,
  statusLive,
  usageReadLive,
} from "./handlers.ts";
import { ManagementKeys } from "./management.ts";
import { poolModeLive } from "./pool-handlers.ts";
import { settings } from "./settings.ts";
import { gatewayMode } from "./team/config.ts";
import { teamClaudeWeeksLive } from "./team/panel-claude-weeks.ts";
import { teamForecastLive } from "./team/panel-forecast.ts";
import { teamGaugesLive } from "./team/panel-gauges.ts";
import { teamHealthLive } from "./team/panel-health.ts";
import { teamPlanningStatusLive } from "./team/panel-planning-status.ts";
import { teamPoolLive } from "./team/panel-pool.ts";
import { teamToolsLive } from "./team/panel-tools.ts";
import { teamUsageLive } from "./team/panel-usage.ts";
import { notConfigured } from "./team/pending-sources.ts";
import { conversation, turnLive } from "./turns.ts";
import {
  historyStatusLive,
  usageAccountsLive,
  usageForecastLive,
  usageOverviewLive,
  usageSeriesLive,
} from "./usage/history-handlers.ts";
import { HistoryStore } from "./usage/history-store.ts";
import {
  HistoryJobs,
  historyStartupLayer,
  historySyncLive,
} from "./usage/history-sync.ts";

if (isMainThread) {
  if (gatewayMode(process.env) === "team") {
    throw new Error("This gateway build only serves personal traffic");
  }
  // An account's name in a models request holds its email. With payloads off (iii-effect/private,
  // above) the SDK leaves fetch unwrapped, so no span of its records a request's full URL.
  const http = FetchHttpClient.layer;

  // The worker's name is the package name; the engine address comes from III_URL, else the local default.
  const worker = layer({
    connections: manifest.connections,
    description:
      "The model front door: relays model traffic to CLIProxyAPI and records each turn, reads its accounts with their limits, models and usage, and shows proposed shares of new conversations across accounts.",
    name: manifest.name,
    version: manifest.version,
  });

  runMain(
    Layer.mergeAll(
      destinationsCheckLayer,
      Layer.mergeAll(historyStartupLayer, frontDoorLayer).pipe(
        Layer.provide(
          serve(
            poolModeLive("personal"),
            statusLive,
            accountsListLive,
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
            balanceExplainLive,
            balanceRunLive,
            historyStatusLive,
            historySyncLive,
            usageAccountsLive,
            usageForecastLive,
            usageOverviewLive,
            usageSeriesLive,
            capacityRunwayLive,
            capacitySampleLive,
            teamGaugesLive,
            teamHealthLive,
            teamPlanningStatusLive,
            teamClaudeWeeksLive,
            teamPoolLive,
            teamToolsLive,
            teamUsageLive,
            teamForecastLive
          )
        )
      ),
      capacitySamplerLayer,
      consolePage(new URL("../ui/dist/", import.meta.url))
    ).pipe(
      // The balancer's triggers: the front door and the account writes nudge it.
      Layer.provide(balanceTriggersLayer()),
      Layer.provide(HistoryJobs.layer),
      Layer.provide(HistoryStore.layer),
      Layer.provide(SignInCompletion.layer),
      Layer.provide(balanceStoreLayer),
      Layer.provide(capacityStoreLayer),
      Layer.provide(conversation.layer),
      Layer.provide(notConfigured),
      Layer.provide(ManagementKeys.layer),
      Layer.provide(AccountEmails.layer),
      Layer.provide(http),
      Layer.provide(settings.layer),
      Layer.provide(worker)
    )
  );
}
