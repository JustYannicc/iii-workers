import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  accountsListLive,
  modelsListLive,
  statusLive,
  usageReadLive,
} from "./handlers.ts";
import { ManagementKeys } from "./management.ts";
import { settings } from "./settings.ts";

// The fetch this process started with. Once connected, the iii SDK wraps globalThis.fetch to trace
// every request with its full URL, query included, and an account's name in a models request
// holds its email. Effect's own client span, which redacts that query, is the one kept.
const unwrappedFetch = globalThis.fetch;
const http = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch)(unwrappedFetch))
);

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  description:
    "Reads CLIProxyAPI instances through their management API: accounts with their limits, models and usage.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(statusLive, accountsListLive, modelsListLive, usageReadLive).pipe(
    Layer.provide(ManagementKeys.layer),
    Layer.provide(http),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
