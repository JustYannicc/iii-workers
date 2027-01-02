// The SDK copies every function's input and output into its traces. A sign-in's input is the
// address the vendor sent the browser back to, with its one-time code in it.
import "iii-effect/private";
import { isMainThread } from "node:worker_threads";

import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { SignInCompletion } from "./account-actions.ts";
import { AccountChanges } from "./account-changes.ts";
import { OwnerReadings } from "./account-owners.ts";
import { AccountEmails } from "./accounts.ts";
import { balanceStoreLayer } from "./balance-store.ts";
import { balanceTriggersLayer } from "./balance-triggers.ts";
import { capacitySamplerLayer } from "./capacity-handlers.ts";
import { capacityStoreLayer } from "./capacity-store.ts";
import { destinationsCheckLayer } from "./destinations.ts";
import { DialReadings } from "./dial-readings.ts";
import { frontDoorLayer } from "./front-door.ts";
import { consoleChecks } from "./managed/console.ts";
import { managedDoor } from "./managed/door.ts";
import { CONSOLE_NAMESPACE } from "./managed/namespaces.ts";
import { startup } from "./managed/transport.ts";
import { workerOptions } from "./managed/worker-options.ts";
import { ManagementKeys } from "./management.ts";
import { managedFunctions, personalFunctions } from "./served.ts";
import { settings } from "./settings.ts";
import { managedPool, notConfigured } from "./team-pool.ts";
import { conversation } from "./turns.ts";
import { runHistoryFetch } from "./usage/history-fetch.ts";
import { HistoryStore } from "./usage/history-store.ts";
import { HistoryJobs, historyStartupLayer } from "./usage/history-sync.ts";
import { usageFeedLayer } from "./usage/usage-feed.ts";

if (isMainThread && process.argv[2] === "history") {
  // For whoever runs this worker, on its own machine (README, "Fetching it once").
  process.exit(
    process.argv[3] === "fetch" ? await Effect.runPromise(runHistoryFetch) : 2
  );
} else if (isMainThread) {
  const config = startup(process.env);
  // An account's name in a models request holds its email. With payloads off (iii-effect/private,
  // above) the SDK leaves fetch unwrapped, so no span of its records a request's full URL.
  const http = FetchHttpClient.layer;

  // The worker's name is the package name; the engine address comes from III_URL, else the local default.
  const options = {
    connections: manifest.connections,
    description:
      "The model front door: relays model traffic to CLIProxyAPI and records each turn, reads its accounts with their limits, models and usage, and shows proposed shares of new conversations across accounts.",
    name: manifest.name,
    version: manifest.version,
  };
  const worker = layer({ ...options, ...workerOptions(config) });

  // A console on the restricted port is in a namespace of its own and gets the page made for it.
  const page = consolePage(
    new URL("../ui/dist/", import.meta.url),
    config.page === "team" && config.console
      ? { namespace: CONSOLE_NAMESPACE, script: "pool.js" }
      : {}
  );
  const services =
    config.page === "team"
      ? managedDoor(
          config,
          Layer.merge(
            serve(
              ...managedFunctions(),
              ...(config.console ? consoleChecks : [])
            ),
            page
          )
        ).pipe(Layer.provide(managedPool))
      : Layer.mergeAll(
          destinationsCheckLayer,
          Layer.mergeAll(
            historyStartupLayer,
            frontDoorLayer,
            usageFeedLayer
          ).pipe(Layer.provide(serve(...personalFunctions()))),
          capacitySamplerLayer,
          page
        ).pipe(
          // The balancer's triggers: the front door and the account writes nudge it.
          Layer.provide(balanceTriggersLayer()),
          Layer.provide(OwnerReadings.layer),
          Layer.provide(HistoryJobs.layer),
          Layer.provide(HistoryStore.layer),
          Layer.provide(SignInCompletion.layer),
          Layer.provide(balanceStoreLayer),
          Layer.provide(DialReadings.layer),
          Layer.provide(AccountChanges.layer),
          Layer.provide(capacityStoreLayer),
          Layer.provide(conversation.layer),
          Layer.provide(notConfigured),
          Layer.provide(ManagementKeys.layer),
          Layer.provide(AccountEmails.layer),
          Layer.provide(http)
        );
  runMain(services.pipe(Layer.provide(settings.layer), Layer.provide(worker)));
}
