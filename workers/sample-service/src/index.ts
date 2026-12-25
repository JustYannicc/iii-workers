// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. A service worker returns what it reads from a person's account, so it
// keeps payloads out; only a worker whose inputs and outputs hold nothing private leaves this out.
import "iii-effect/private";
import { Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { itemEvents, forgetting } from "./events.ts";
import {
  listItemsLive,
  describeOrderLive,
  placeOrderLive,
} from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Sample Service's items as functions, for any Sample Service account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, the event and the poll behind it, and the description connect needs, registered
// when the worker starts. The settings layer sits between them and the connection.
// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

runMain(
  Layer.mergeAll(
    serve(listItemsLive, placeOrderLive, describeOrderLive),
    itemEvents.layer,
    forgetting,
    service.registered,
    page
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
