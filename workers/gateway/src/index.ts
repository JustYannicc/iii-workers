import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  removeAccountLive,
  setEnabledLive,
  signInCancelLive,
  signInFinishLive,
  signInStartLive,
  signInStatusLive,
} from "./account-actions.ts";
import { consoleUiLayer, uiContentLive } from "./console-ui.ts";
import { frontDoorLayer } from "./front-door.ts";
import {
  accountsListLive,
  modelsListLive,
  statusLive,
  usageReadLive,
} from "./handlers.ts";
import { ManagementKeys } from "./management.ts";
import { settings } from "./settings.ts";
import { conversation, turnLive } from "./turns.ts";

// The fetch this process started with. Once connected, the iii SDK wraps globalThis.fetch to trace
// every request with its full URL, query included, and an account's name in a models request
// holds its email. Effect's own client span, which redacts that query, is the one kept.
const unwrappedFetch = globalThis.fetch;

// The SDK copies every function's input and output into its traces. A sign-in's input is the
// address the vendor sent the browser back to, with its one-time code in it.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";
const http = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch)(unwrappedFetch))
);

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  description:
    "The model front door: relays model traffic to CLIProxyAPI and records each turn, and reads its accounts with their limits, models and usage.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    serve(
      statusLive,
      accountsListLive,
      modelsListLive,
      usageReadLive,
      turnLive,
      setEnabledLive,
      removeAccountLive,
      signInStartLive,
      signInFinishLive,
      signInStatusLive,
      signInCancelLive,
      uiContentLive
    ),
    frontDoorLayer,
    consoleUiLayer
  ).pipe(
    Layer.provide(conversation.layer),
    Layer.provide(ManagementKeys.layer),
    Layer.provide(http),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
