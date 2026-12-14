// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { served } from "./served.ts";
import { service } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "A Google Workspace's administration for an administrator's Google account connected through connect: users, groups, org units, domains, roles, devices, printers, rooms, audit and usage reports, data transfers.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(Layer.mergeAll(served, service.registered).pipe(Layer.provide(worker)));
